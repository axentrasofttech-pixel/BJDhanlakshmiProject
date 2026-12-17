import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Trophy,
  Award,
  Package,
  AlertCircle,
  ArrowRight,
  PlayCircle,
  CheckCircle2,
  Lock,
  Unlock,
  RefreshCw,
  Sparkles,
  Users,
  Building2,
  Gift,
  ShieldAlert,
  ChevronRight,
  Eye,
  Check,
  X,
  RotateCw,
  Search,
  Filter,
  History,
  FileText,
  Calendar,
  RotateCcw,
  HelpCircle,
  FlaskConical,
  Plus,
  Info,
  Pause,
  Layers,
  List,
  Ticket,
  Crown,
  ChevronDown,
  MapPin,
  Play
} from 'lucide-react';
import SpinWheel, { WheelSegment } from '../../components/draw/SpinWheel';
import { useWheelFit } from '../../components/draw/useWheelFit';
import '../../styles/draw-tokens.css';
import LoanNumberSlotMachine from '../../components/draw/LoanNumberSlotMachine';
import Confetti from '../../components/draw/Confetti';
import PostDrawWinnersAnnouncement from '../../components/draw/PostDrawWinnersAnnouncement';
import { exportToExcel, buildExportFilename } from '../../utils/excelExport';
import { levelLabel, levelPluralLabel } from '../../utils/levelLabels';
import HierarchicalDrawWorkflow from './HierarchicalDrawWorkflow';
import { AdminExcelExportButton } from '../../components/admin/AdminExcelExportButton';
import { formatISTDateTime } from '../../utils/timezone';
import { diamondDisplayName } from '../../utils/diamondName';
import { countNoun } from '../../utils/plural';
import { useDrawsLocked, isDrawsLockedResponse, DRAWS_LOCKED_UI_MESSAGE } from '../../hooks/useDrawsLocked';

export type DrawLevel = 'BSM' | 'ASM' | 'RSM' | 'ZSM';

interface ScopeItem {
  scope_id: number;
  scope_name: string;
  display_order?: number;
  issued_coupons: number;
  customer_assigned_coupons: number;
  total_retailer_coupons?: number;
  total_customers?: number;
  excluded_no_loan_number_count?: number;
  previously_excluded_winners: number;
  eligible_unique_customers: number;
  min_coupons_required?: number;
  is_locked: boolean;
  is_completed?: boolean;
  is_eligible?: boolean;
  lock_reason: string | null;
  exclusion_reason?: string | null;
  condition_name: string;
  total_gifts: number;
  active_batch?: any | null;
  completed_batch?: any | null;
}

interface GiftBreakdownItem {
  prize_id: number;
  name: string;
  quantity: number;
  tier: number;
}

export interface ScopeParticipantItem {
  customer_id: number;
  customer_name: string;
  customer_mobile: string | null;
  masked_mobile: string | null;
  loan_number: string | null;
  retailer_id: number;
  shop_name: string;
  coupon_count?: number;
  coupons_count: number;
  chances?: number;
  chance_percentage?: number;
  coupon_codes: string[];
}

interface PreviewData {
  draw_level: DrawLevel;
  zsm_id: number;
  scope_id: number;
  scope_name: string;
  issued_coupons: number;
  customer_assigned_coupons: number;
  total_tickets?: number;
  eligible_unique_customers: number;
  excluded_no_loan_number_count?: number;
  previously_excluded_winners: number;
  is_locked: boolean;
  lock_reason: string | null;
  undersubscribed_warning?: string | null;
  applicable_condition: string | null;
  total_gifts: number;
  gift_breakdown: GiftBreakdownItem[];
  inventory_status: {
    prize_id: number;
    name: string;
    requested_quantity: number;
    available_quantity: number;
    shortage: boolean;
  }[];
  has_inventory_shortage: boolean;
  active_batch: any | null;
  participants?: ScopeParticipantItem[];
}

export function AdminDrawsDashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Navigation Tabs: Draws vs History (synchronized with ?tab= search param)
  const [activeMainTab, setActiveMainTab] = useState<'DRAWS' | 'HISTORY'>(() => {
    return searchParams.get('tab')?.toUpperCase() === 'HISTORY' ? 'HISTORY' : 'DRAWS';
  });

  // Dynamic ZSMs from database hierarchy
  const [zsmList, setZsmList] = useState<{ id: number; name: string; full_name: string; display_label?: string; is_diamond1?: boolean }[]>([]);
  const [selectedZsmId, setSelectedZsmId] = useState<number>(() => {
    const p = Number(searchParams.get('zsmId'));
    return p > 0 ? p : 472;
  });
  // "Diamond — Sandip Karale" (the id stays in tooltips only)
  const selectedZsmEntry = zsmList.find((z) => z.id === selectedZsmId);
  const selectedZsmLabel = selectedZsmEntry
    ? selectedZsmEntry.display_label || diamondDisplayName(selectedZsmEntry.name, selectedZsmEntry.full_name)
    : levelLabel('ZSM');

  // Draw Level state (synchronized with ?level= search param)
  const [selectedLevel, setSelectedLevel] = useState<DrawLevel>(() => {
    const l = searchParams.get('level')?.toUpperCase();
    return (l && ['BSM', 'ASM', 'RSM', 'ZSM'].includes(l)) ? (l as DrawLevel) : 'BSM';
  });

  const [exportingHistoryExcel, setExportingHistoryExcel] = useState(false);
  const handleExportDrawHistoryExcel = async () => {
    if (historyBatches.length === 0) {
      alert('No draw batches to export.');
      return;
    }
    setExportingHistoryExcel(true);
    try {
      const scopeName = selectedZsmId ? 'ZSM_' + selectedZsmId : 'All';
      const filename = buildExportFilename('Draw_Batches_History', scopeName);

      const rows = historyBatches.map((b: any, idx: number) => [
        idx + 1,
        b.batch_id,
        b.draw_level,
        b.scope_name,
        b.scope_type || '—',
        Number(b.total_coupons || 0),
        Number(b.revealed_winners_count ?? b.winners_count ?? 0),
        Number(b.winners_count ?? b.total_winners_count ?? 0),
        b.status,
        b.candidates_hash || '—',
        b.winners_hash || '—',
        b.conducted_at ? formatISTDateTime(b.conducted_at) : (b.created_at ? formatISTDateTime(b.created_at) : '—')
      ]);

      await exportToExcel({
        filename,
        sheetName: 'Draw Batches',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — AUDITED DRAW BATCHES & HISTORY',
        subtitle: 'Scope: ' + scopeName + ' | Conducted Batches: ' + historyBatches.length,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Batch ID', width: 28, align: 'center' },
          { header: 'Draw Level', width: 14, align: 'center' },
          { header: 'Scope Name', width: 26 },
          { header: 'Scope Type', width: 16, align: 'center' },
          { header: 'Eligible Coupons', width: 18, align: 'right' },
          { header: 'Revealed Winners', width: 18, align: 'right' },
          { header: 'Total Winners', width: 16, align: 'right' },
          { header: 'Draw Status', width: 16, align: 'center' },
          { header: 'Candidates Hash (SHA-256)', width: 42 },
          { header: 'Winners Hash (SHA-256)', width: 42 },
          { header: 'Conducted At (IST)', width: 24, align: 'center' }
        ],
        rows
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export draw history');
    } finally {
      setExportingHistoryExcel(false);
    }
  };

  const [exportingScopesExcel, setExportingScopesExcel] = useState(false);
  const handleExportDrawScopesExcel = async () => {
    if (scopes.length === 0) {
      alert('No draw scopes available to export.');
      return;
    }
    setExportingScopesExcel(true);
    try {
      const scopeName = selectedLevel + (selectedZsmId ? '_ZSM_' + selectedZsmId : '');
      const filename = buildExportFilename('Lucky_Draw_Scopes', scopeName);

      const rows = scopes.map((s, idx) => [
        idx + 1,
        s.scope_id,
        s.scope_name,
        selectedLevel,
        Number(s.customer_assigned_coupons || s.issued_coupons || 0),
        Number(s.eligible_unique_customers || 0),
        Number(s.total_gifts || 0),
        s.is_completed ? 'Completed' : s.is_locked ? 'Locked' : 'Ready'
      ]);

      const totalCoupons = scopes.reduce((acc, s) => acc + Number(s.customer_assigned_coupons || s.issued_coupons || 0), 0);
      const totalEligible = scopes.reduce((acc, s) => acc + Number(s.eligible_unique_customers || 0), 0);
      const totalGifts = scopes.reduce((acc, s) => acc + Number(s.total_gifts || 0), 0);

      const totalRow = [
        'TOTAL',
        scopes.length + ' Scopes',
        '',
        '',
        totalCoupons,
        totalEligible,
        totalGifts,
        ''
      ];

      await exportToExcel({
        filename,
        sheetName: 'Draw Scopes',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — LUCKY DRAW SCOPES & ELIGIBILITY',
        subtitle: 'Level: ' + selectedLevel + ' | Scopes: ' + scopes.length,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Scope ID', width: 14, align: 'center' },
          { header: 'Scope / Territory Name', width: 28 },
          { header: 'Draw Level', width: 14, align: 'center' },
          { header: 'Assigned Coupons', width: 18, align: 'right' },
          { header: 'Eligible Unique Customers', width: 24, align: 'right' },
          { header: 'Total Gifts', width: 14, align: 'right' },
          { header: 'Status', width: 16, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export draw scopes');
    } finally {
      setExportingScopesExcel(false);
    }
  };

  const [exportingParticipantsExcel, setExportingParticipantsExcel] = useState(false);
  const handleExportParticipantsExcel = async () => {
    if (locationParticipants.length === 0) {
      alert('No participants to export.');
      return;
    }
    setExportingParticipantsExcel(true);
    try {
      const scopeName = locationDetails?.scope_name || 'Draw_Scope';
      const filename = buildExportFilename('Eligible_Draw_Participants', scopeName);

      const rows = (filteredLocationParticipants.length > 0 ? filteredLocationParticipants : locationParticipants).map((p: any, idx: number) => [
        idx + 1,
        p.customer_name || '—',
        p.customer_mobile || '—',
        p.loan_number || '—',
        p.shop_name || '—',
        Array.isArray(p.coupon_codes) ? p.coupon_codes.join(', ') : (p.coupon_codes || '—'),
        Number(p.coupons_count || 1)
      ]);

      const totalCoupons = (filteredLocationParticipants.length > 0 ? filteredLocationParticipants : locationParticipants)
        .reduce((acc: number, p: any) => acc + Number(p.coupons_count || 1), 0);

      const totalRow = [
        'TOTAL',
        rows.length + ' Customers',
        '',
        '',
        '',
        'Total Eligible Coupons:',
        totalCoupons
      ];

      await exportToExcel({
        filename,
        sheetName: 'Eligible Participants',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — ELIGIBLE DRAW PARTICIPANTS',
        subtitle: 'Scope: ' + scopeName + ' | Search: ' + (participantSearchQuery || 'None'),
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Customer Name', width: 24 },
          { header: 'Mobile Number', width: 16, align: 'center' },
          { header: 'Loan Number', width: 18, align: 'center' },
          { header: 'Retailer / Shop', width: 26 },
          { header: 'Assigned Coupon Codes', width: 36 },
          { header: 'Coupons Count', width: 16, align: 'right' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export participants to Excel');
    } finally {
      setExportingParticipantsExcel(false);
    }
  };
  const [scopes, setScopes] = useState<ScopeItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'READY' | 'LOCKED' | 'IN_PROGRESS'>('ALL');

  // Draw Execution State (Direct execution without confirmation popup)
  const [isStartingBatch, setIsStartingBatch] = useState<boolean>(false);
  const [executingScopeId, setExecutingScopeId] = useState<number | null>(null);

  // Active Batch Sequential Reveal State
  const [activeBatch, setActiveBatch] = useState<any | null>(null);
  const [currentWinner, setCurrentWinner] = useState<any | null>(null);
  const [wheelSegments, setWheelSegments] = useState<WheelSegment[]>([]);
  const [winningIndex, setWinningIndex] = useState<number>(0);
  const [isSpinning, setIsSpinning] = useState<boolean>(false);
  const [winnerRevealed, setWinnerRevealed] = useState<boolean>(false);
  const [revealedWinnersList, setRevealedWinnersList] = useState<any[]>([]);
  const [batchCompleted, setBatchCompleted] = useState<boolean>(false);
  const [actionMessage, setActionMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Race condition protection sequence refs
  const scopesRequestIdRef = useRef<number>(0);
  const locationRequestIdRef = useRef<number>(0);
  const isExitingBatchRef = useRef<boolean>(false);
  const previousUrlBatchIdRef = useRef<string | null>(null);
  const activeBatchRef = useRef<any>(null);

  // Selected Location Drilldown & Participants State (BSM Level)
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(() => {
    const loc = Number(searchParams.get('locationId') || searchParams.get('scopeId'));
    return loc > 0 ? loc : null;
  });
  const [locationParticipants, setLocationParticipants] = useState<ScopeParticipantItem[]>([]);
  const [locationDetails, setLocationDetails] = useState<any | null>(null);
  const [loadingLocationParticipants, setLoadingLocationParticipants] = useState<boolean>(false);
  const [locationParticipantsError, setLocationParticipantsError] = useState<string>('');
  const [participantSearchQuery, setParticipantSearchQuery] = useState<string>('');

  // Single-Spin Complete Draw Results View Mode and Search Filter
  const [completedViewMode, setCompletedViewMode] = useState<'GROUPED' | 'TABLE'>('GROUPED');
  const [winnerFilterQuery, setWinnerFilterQuery] = useState<string>('');

  // History & Audit State
  const [historyBatches, setHistoryBatches] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [selectedSnapshotBatch, setSelectedSnapshotBatch] = useState<any | null>(null);
  const [selectedWinnersBatch, setSelectedWinnersBatch] = useState<any | null>(null);
  const [batchWinnersList, setBatchWinnersList] = useState<any[]>([]);
  const [loadingBatchWinners, setLoadingBatchWinners] = useState<boolean>(false);

  // Previous Draws Modal / History Selector State
  const [historyModalOpen, setHistoryModalOpen] = useState<boolean>(false);
  const [completedDrawsList, setCompletedDrawsList] = useState<any[]>([]);
  const [loadingCompletedDraws, setLoadingCompletedDraws] = useState<boolean>(false);
  const [historySearchQuery, setHistorySearchQuery] = useState<string>('');
  const [historyLevelFilter, setHistoryLevelFilter] = useState<'ALL' | 'BSM' | 'ASM' | 'RSM' | 'ZSM'>('ALL');
  const [isHistoricalViewBatch, setIsHistoricalViewBatch] = useState<boolean>(false);

  // View Prizes / Gifts Modal State
  const [prizesModalOpen, setPrizesModalOpen] = useState<boolean>(false);
  const [prizesLoading, setPrizesLoading] = useState<boolean>(false);
  const [prizesData, setPrizesData] = useState<any | null>(null);
  const [prizesError, setPrizesError] = useState<string>('');
  const [selectedPrizesScopeId, setSelectedPrizesScopeId] = useState<number | null>(null);
  const [bsmSelectedConditionIndex, setBsmSelectedConditionIndex] = useState<number>(0);

  // DRAW LOCK (DB-only, server answers 423): the revert action is disabled while locked
  const { drawsLocked, refreshDrawsLocked } = useDrawsLocked();

  // Revert Draw Modal State
  const [revertModalOpen, setRevertModalOpen] = useState<boolean>(false);
  const [batchToRevert, setBatchToRevert] = useState<any | null>(null);
  const [revertConfirmed, setRevertConfirmed] = useState<boolean>(false);
  const [revertReason, setRevertReason] = useState<string>('');
  const [reverting, setReverting] = useState<boolean>(false);
  const [revertError, setRevertError] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<string>('');

  // Unmapped Retailers Warning & Proof Export State
  const [unmappedCounts, setUnmappedCounts] = useState<{ retailers: number; coupons: number }>({
    retailers: 0,
    coupons: 0
  });
  const [unmappedModalOpen, setUnmappedModalOpen] = useState<boolean>(false);
  const [unmappedRetailersList, setUnmappedRetailersList] = useState<any[]>([]);
  const [loadingUnmapped, setLoadingUnmapped] = useState<boolean>(false);
  const [exportingBatchWinnersExcel, setExportingBatchWinnersExcel] = useState<boolean>(false);

  // Data Issues (excluded missing/junk/conflicting loans) Modal State
  const [dataIssuesModalOpen, setDataIssuesModalOpen] = useState<boolean>(false);
  const [dataIssuesList, setDataIssuesList] = useState<any[]>([]);
  const [dataIssuesSummary, setDataIssuesSummary] = useState<Record<string, number> | null>(null);
  const [dataIssuesTypeFilter, setDataIssuesTypeFilter] = useState<string>('ALL');
  const [dataIssuesSearch, setDataIssuesSearch] = useState<string>('');
  const [loadingDataIssues, setLoadingDataIssues] = useState<boolean>(false);
  const [exportingDataIssuesExcel, setExportingDataIssuesExcel] = useState<boolean>(false);

  // Why Not Eligible Modal State
  const [whyNotEligibleOpen, setWhyNotEligibleOpen] = useState<boolean>(false);
  const [whyNotFilter, setWhyNotFilter] = useState<'ALL' | 'BELOW_THRESHOLD' | 'COMPLETED' | 'OTHER'>('ALL');
  const [whyNotSearch, setWhyNotSearch] = useState<string>('');

  // Issue Test Coupons Modal State
  const [issueTestModalOpen, setIssueTestModalOpen] = useState<boolean>(false);
  const [testScopeId, setTestScopeId] = useState<number | null>(null);
  const [testRetailerId, setTestRetailerId] = useState<number | ''>('');
  const [testRetailersList, setTestRetailersList] = useState<any[]>([]);
  const [loadingRetailers, setLoadingRetailers] = useState<boolean>(false);
  const [testCouponsCount, setTestCouponsCount] = useState<number>(250);
  const [isIssuingTestCoupons, setIsIssuingTestCoupons] = useState<boolean>(false);
  const [testIssueError, setTestIssueError] = useState<string>('');
  const [testEnvStatus, setTestEnvStatus] = useState<any>(null);
  const [loadingTestEnvStatus, setLoadingTestEnvStatus] = useState<boolean>(false);

  // Keyboard Escape Handler for accessible modal closing
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (historyModalOpen) setHistoryModalOpen(false);
        if (prizesModalOpen) setPrizesModalOpen(false);
        if (revertModalOpen && !reverting) setRevertModalOpen(false);
        if (whyNotEligibleOpen) setWhyNotEligibleOpen(false);
        if (issueTestModalOpen && !isIssuingTestCoupons) setIssueTestModalOpen(false);
        if (selectedSnapshotBatch) setSelectedSnapshotBatch(null);
        if (selectedWinnersBatch) setSelectedWinnersBatch(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    historyModalOpen,
    prizesModalOpen,
    revertModalOpen,
    whyNotEligibleOpen,
    issueTestModalOpen,
    selectedSnapshotBatch,
    selectedWinnersBatch,
    isStartingBatch,
    reverting,
    isIssuingTestCoupons
  ]);

  // Body scroll lock effect when any modal is open
  useEffect(() => {
    const isAnyModalOpen =
      historyModalOpen ||
      prizesModalOpen ||
      revertModalOpen ||
      whyNotEligibleOpen ||
      issueTestModalOpen ||
      Boolean(selectedSnapshotBatch) ||
      Boolean(selectedWinnersBatch);

    if (isAnyModalOpen) {
      const originalStyle = window.getComputedStyle(document.body).overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = originalStyle;
      };
    }
  }, [
    historyModalOpen,
    prizesModalOpen,
    revertModalOpen,
    whyNotEligibleOpen,
    issueTestModalOpen,
    selectedSnapshotBatch,
    selectedWinnersBatch
  ]);

  const getAuthToken = () =>
    sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || '';

  // Fetch retailers for a given scope
  const fetchRetailersForScope = async (scId: number) => {
    setLoadingRetailers(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/test-coupons/retailers?drawLevel=${selectedLevel}&scopeId=${scId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setTestRetailersList(data.retailers || []);
      } else {
        setTestRetailersList([]);
      }
    } catch (e) {
      console.error('Failed to fetch retailers for scope:', e);
      setTestRetailersList([]);
    } finally {
      setLoadingRetailers(false);
    }
  };

  // Open Issue Test Coupons Modal
  const handleOpenIssueTest = (scopeId?: number) => {
    const targetScopeId =
      scopeId ||
      selectedLocationId ||
      scopes.find(
        (s) =>
          !s.is_completed &&
          s.customer_assigned_coupons < (s.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1))
      )?.scope_id ||
      (scopes.length > 0 ? scopes[0].scope_id : null);

    setTestScopeId(targetScopeId);
    setTestRetailerId('');
    setTestIssueError('');
    setIsIssuingTestCoupons(false);
    setTestEnvStatus(null);
    setLoadingTestEnvStatus(true);

    fetch('/api/draw/test-coupons/status', {
      headers: { Authorization: `Bearer ${getAuthToken()}` }
    })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          setTestEnvStatus(data);
          if (!data.canIssueTestCoupons && data.rejectionReason) {
            setTestIssueError(data.rejectionReason);
          }
        }
      })
      .catch(e => console.error('Failed to fetch test environment status:', e))
      .finally(() => setLoadingTestEnvStatus(false));

    if (targetScopeId) {
      const targetScope = scopes.find(s => s.scope_id === targetScopeId);
      const minReq = targetScope?.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
      const curr = targetScope?.customer_assigned_coupons || 0;
      const needed = Math.max(1, minReq - curr);
      setTestCouponsCount(needed > 0 ? needed : (selectedLevel === 'BSM' ? 250 : 10));
      fetchRetailersForScope(targetScopeId);
    }

    setIssueTestModalOpen(true);
  };

  // Execute Issue Test Coupons
  const handleExecuteIssueTestCoupons = async () => {
    if (!testScopeId || testCouponsCount <= 0 || isIssuingTestCoupons) return;
    setIsIssuingTestCoupons(true);
    setTestIssueError('');

    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/test-coupons/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          drawLevel: selectedLevel,
          zsmId: selectedZsmId,
          scopeId: testScopeId,
          retailerId: testRetailerId ? Number(testRetailerId) : undefined,
          couponsCount: testCouponsCount
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setIssueTestModalOpen(false);
        setToastMessage(data.message);
        setTimeout(() => setToastMessage(''), 7000);
        fetchScopes();
        fetchHistory();
        if (selectedLocationId && selectedLevel === 'BSM') {
          fetchLocationParticipants(selectedLocationId);
        }
      } else {
        setTestIssueError(data.message || 'Failed to issue test customer coupons.');
      }
    } catch (err: any) {
      console.error('Error issuing test coupons:', err);
      setTestIssueError('Network error issuing test coupons.');
    } finally {
      setIsIssuingTestCoupons(false);
    }
  };

  // Fetch authoritative prize data from backend
  const fetchPrizesData = async (scopeId?: number | null, levelOverride?: DrawLevel, zsmOverride?: number) => {
    const level = levelOverride || selectedLevel;
    const zsm = zsmOverride || selectedZsmId;
    setPrizesLoading(true);
    setPrizesError('');
    try {
      const token = getAuthToken();
      let url = `/api/draw/prizes?drawLevel=${level}&zsmId=${zsm}`;
      if (scopeId) {
        url += `&scopeId=${scopeId}`;
      }
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setPrizesData(data);
      } else {
        setPrizesError(data.message || 'Failed to fetch prize details.');
      }
    } catch (err: any) {
      console.error('Error fetching prizes:', err);
      setPrizesError('Network error fetching prize catalog.');
    } finally {
      setPrizesLoading(false);
    }
  };

  // Open View Gifts modal (complete catalog view)
  const handleOpenPrizes = async (scopeId?: number) => {
    const targetScopeId = scopeId ?? null;
    setSelectedPrizesScopeId(targetScopeId);
    setBsmSelectedConditionIndex(0);
    setPrizesModalOpen(true);
    await fetchPrizesData(targetScopeId);
  };

  // Keep prize modal in sync when level or ZSM changes while modal is open
  useEffect(() => {
    if (prizesModalOpen) {
      fetchPrizesData(selectedPrizesScopeId);
    }
  }, [selectedLevel, selectedZsmId, prizesModalOpen]);

  // Open Revert Draw modal
  const handleOpenRevert = (batch: any) => {
    setBatchToRevert(batch);
    setRevertConfirmed(false);
    setRevertReason('');
    setRevertError('');
    setRevertModalOpen(true);
  };

  // Execute Revert Draw
  const handleExecuteRevert = async () => {
    if (!batchToRevert || !revertConfirmed || reverting) return;
    setReverting(true);
    setRevertError('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/batch/revert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          batchId: batchToRevert.batch_id || batchToRevert.id,
          reason: revertReason || 'Admin manual revert from dashboard'
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const revertedId = batchToRevert.batch_id || batchToRevert.id;
        setRevertModalOpen(false);
        setBatchToRevert(null);
        setToastMessage(data.message || `Draw batch ${revertedId} successfully reverted.`);
        setTimeout(() => setToastMessage(''), 6000);

        if (activeBatch && (activeBatch.batch_id === revertedId || activeBatch.id === revertedId)) {
          activeBatchRef.current = null;
          setActiveBatch(null);
          setBatchCompleted(false);
          setWinnerRevealed(false);
          setRevealedWinnersList([]);
          setIsHistoricalViewBatch(false);
          setActiveMainTab('HISTORY');
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.delete('batchId');
            next.delete('view');
            next.set('tab', 'history');
            return next;
          });
        }

        fetchScopes();
        fetchHistory();
      } else {
        if (isDrawsLockedResponse(res.status, data)) refreshDrawsLocked();
        setRevertError(data.message || 'Failed to revert draw batch.');
      }
    } catch (err: any) {
      console.error('Error reverting batch:', err);
      setRevertError('Network error executing draw revert.');
    } finally {
      setReverting(false);
    }
  };

  // 1. Fetch Dynamic ZSMs on mount
  useEffect(() => {
    const fetchZsms = async () => {
      try {
        const token = getAuthToken();
        const res = await fetch('/api/draw/zsms', {
          headers: { Authorization: `Bearer ${token}` }
        });
        const data = await res.json();
        if (data.success && Array.isArray(data.zsms) && data.zsms.length > 0) {
          setZsmList(data.zsms);
          if (!data.zsms.some((z: any) => z.id === selectedZsmId)) {
            setSelectedZsmId(data.zsms[0].id);
          }
        }
      } catch (err) {
        console.error('Error fetching ZSMs:', err);
      }
    };
    fetchZsms();
  }, []);

  // 2. Fetch scopes whenever Level or ZSM changes (with sequence ID guard to prevent race conditions)
  const fetchScopes = useCallback(async () => {
    if (activeMainTab !== 'DRAWS') return;
    const currentReqId = ++scopesRequestIdRef.current;
    setLoading(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/scopes?drawLevel=${selectedLevel}&zsmId=${selectedZsmId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      // Drop stale out-of-order response
      if (currentReqId !== scopesRequestIdRef.current) return;

      if (res.ok && data.success) {
        setScopes(data.scopes || []);
        setUnmappedCounts({
          retailers: Number(data.unmapped_retailers_count || 0),
          coupons: Number(data.unmapped_coupons_count || 0)
        });
      } else {
        setErrorMessage(data.message || 'Failed to fetch draw scopes.');
        setScopes([]);
        setUnmappedCounts({ retailers: 0, coupons: 0 });
      }
    } catch (err: any) {
      if (currentReqId !== scopesRequestIdRef.current) return;
      console.error(err);
      setErrorMessage('Network error fetching draw scopes. Please check your connection and retry.');
      setScopes([]);
    } finally {
      if (currentReqId === scopesRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [selectedLevel, selectedZsmId, activeMainTab]);

  useEffect(() => {
    fetchScopes();
  }, [fetchScopes]);

  // 2b. Fetch eligible customers & assigned coupons for a specific location (Location-Wise Draw)
  const fetchLocationParticipants = useCallback(async (locationId: number) => {
    const currentReqId = ++locationRequestIdRef.current;
    setLoadingLocationParticipants(true);
    setLocationParticipantsError('');
    // Clear previous participants immediately to prevent stale data display
    setLocationParticipants([]);
    setLocationDetails(null);

    try {
      const token = getAuthToken();
      const res = await fetch(
        `/api/draw/scope/participants?drawLevel=BSM&zsmId=${selectedZsmId}&scopeId=${locationId}`,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      const data = await res.json();
      // Drop stale out-of-order response if user changed location rapidly
      if (currentReqId !== locationRequestIdRef.current) return;

      if (res.ok && data.success) {
        setLocationParticipants(data.participants || []);
        setLocationDetails({
          scope_id: data.scope_id,
          scope_name: data.scope_name,
          customer_assigned_coupons: data.customer_assigned_coupons,
          total_tickets: data.total_tickets ?? data.eligible_coupons_count,
          eligible_unique_customers: data.eligible_unique_customers,
          excluded_no_loan_number_count: data.excluded_no_loan_number_count || 0,
          total_retailer_coupons: data.total_retailer_coupons,
          total_customers: data.total_customers,
          min_coupons_required: data.min_coupons_required,
          requires_issue: data.requires_issue,
          is_eligible: data.is_eligible,
          is_completed: data.is_completed,
          active_batch: data.active_batch,
          completed_batch: data.completed_batch,
          applicable_condition: data.applicable_condition,
          condition_name: data.condition_name,
          total_gifts: data.total_gifts,
          lock_reason: data.lock_reason,
          exclusion_reason: data.exclusion_reason
        });
      } else {
        setLocationParticipantsError(data.message || 'Failed to load participants for this location.');
        setLocationParticipants([]);
        setLocationDetails(null);
      }
    } catch (err: any) {
      if (currentReqId !== locationRequestIdRef.current) return;
      console.error('Error fetching location participants:', err);
      setLocationParticipantsError('Network error loading customer and coupon participants.');
      setLocationParticipants([]);
      setLocationDetails(null);
    } finally {
      if (currentReqId === locationRequestIdRef.current) {
        setLoadingLocationParticipants(false);
      }
    }
  }, [selectedZsmId]);

  // Reset location drilldown state when Level or ZSM changes to prevent stale data
  useEffect(() => {
    setSelectedLocationId(null);
    setLocationParticipants([]);
    setLocationDetails(null);
    setLocationParticipantsError('');
    setParticipantSearchQuery('');
  }, [selectedLevel, selectedZsmId]);

  // Load location participants whenever a specific location is selected under BSM
  useEffect(() => {
    if (selectedLocationId !== null && selectedLevel === 'BSM') {
      fetchLocationParticipants(selectedLocationId);
    }
  }, [selectedLocationId, selectedLevel, fetchLocationParticipants]);

  // 3. Fetch Draw History
  const fetchHistory = useCallback(async () => {
    if (activeMainTab !== 'HISTORY') return;
    setHistoryLoading(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/history?zsmId=${selectedZsmId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.success) {
        setHistoryBatches(data.history || []);
      } else {
        setHistoryBatches([]);
      }
    } catch (err) {
      console.error('Error fetching history:', err);
      setHistoryBatches([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [selectedZsmId, activeMainTab]);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  // 3b. Fetch & View Winners for a Batch
  const handleOpenBatchWinners = async (batch: any) => {
    setSelectedWinnersBatch(batch);
    setLoadingBatchWinners(true);
    setBatchWinnersList([]);
    try {
      const token = getAuthToken();
      const batchId = batch.batch_id || batch.id;
      const res = await fetch(`/api/draw/batch/winners?batchId=${encodeURIComponent(batchId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setBatchWinnersList(data.winners || []);
        setSelectedWinnersBatch((prev: any) => ({
          ...(prev || batch),
          candidates_hash: data.candidates_hash || data.batch?.candidates_hash || prev?.candidates_hash || null,
          winners_hash: data.winners_hash || data.batch?.winners_hash || prev?.winners_hash || null,
          algorithm_version: data.algorithm_version || data.batch?.algorithm_version || prev?.algorithm_version || null,
          status: data.batch?.status || prev?.status
        }));
      } else {
        alert(data.message || 'Failed to fetch batch winners.');
      }
    } catch (err) {
      console.error('Error fetching batch winners:', err);
      alert('Network error loading batch winners.');
    } finally {
      setLoadingBatchWinners(false);
    }
  };

  const handleOpenUnmappedModal = async () => {
    setUnmappedModalOpen(true);
    setLoadingUnmapped(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/unmapped-retailers?zsmId=${selectedZsmId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setUnmappedRetailersList(data.retailers || []);
      } else {
        setUnmappedRetailersList([]);
      }
    } catch (err) {
      console.error('Error fetching unmapped retailers:', err);
      setUnmappedRetailersList([]);
    } finally {
      setLoadingUnmapped(false);
    }
  };

  const handleOpenDataIssuesModal = async (typeFilter = 'ALL') => {
    setDataIssuesModalOpen(true);
    setDataIssuesTypeFilter(typeFilter);
    setLoadingDataIssues(true);
    try {
      const token = getAuthToken();
      const res = await fetch(
        `/api/draw/data-issues?drawLevel=ZSM&zsmId=${selectedZsmId}&limit=1000`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (res.ok && data.success) {
        setDataIssuesList(data.issues || []);
        setDataIssuesSummary(data.summary || null);
      } else {
        setDataIssuesList([]);
        setDataIssuesSummary(null);
      }
    } catch (err) {
      console.error('Error fetching draw data issues:', err);
      setDataIssuesList([]);
    } finally {
      setLoadingDataIssues(false);
    }
  };

  const handleExportDataIssuesExcel = async () => {
    if (dataIssuesList.length === 0) return;
    setExportingDataIssuesExcel(true);
    try {
      const filename = buildExportFilename('Draw_Data_Issues', `${levelLabel('ZSM')}_${selectedZsmId}`);
      const rows = dataIssuesList.map((i: any, idx: number) => [
        idx + 1,
        i.type,
        i.loan_number || '(Missing)',
        (i.customer_names || i.customer_ids || []).join(', '),
        (i.retailer_names || i.retailer_ids || []).join(', '),
        (i.location_names || i.location_ids || []).join(', '),
        (i.bsm_names || i.bsm_ids || []).join(', '),
        (i.coupon_ids || []).join(', '),
        i.detail || ''
      ]);
      await exportToExcel({
        filename,
        sheetName: 'Data Issues',
        title: `B.J. DHANLAKSHMI MAHAEVENTS — EXCLUDED DRAW DATA ISSUES (${selectedZsmLabel.toUpperCase()})`,
        subtitle: `Never drawn, never silently fixed. Total issues: ${dataIssuesList.length}`,
        columns: [
          { header: '#', width: 6, align: 'center' },
          { header: 'Issue Type', width: 28 },
          { header: 'Loan Number', width: 18 },
          { header: 'Customers', width: 26 },
          { header: 'Retailers', width: 26 },
          { header: 'Locations', width: 22 },
          { header: levelPluralLabel('BSM'), width: 22 },
          { header: 'Coupon IDs', width: 32 },
          { header: 'Detail', width: 42 },
        ],
        rows,
      });
    } catch (err: any) {
      alert(err?.message || 'Failed to export data issues');
    } finally {
      setExportingDataIssuesExcel(false);
    }
  };

  const handleExportBatchWinnersExcel = async () => {
    if (!selectedWinnersBatch || batchWinnersList.length === 0) return;
    setExportingBatchWinnersExcel(true);
    try {
      const batchId = selectedWinnersBatch.batch_id || selectedWinnersBatch.id;
      const filename = buildExportFilename('Batch_Winners', batchId);
      const candidatesHash = selectedWinnersBatch.candidates_hash || '—';
      const winnersHash = selectedWinnersBatch.winners_hash || '—';
      const rows = batchWinnersList.map((w: any, idx: number) => [
        w.reveal_order || idx + 1,
        w.customer_name || '—',
        w.customer_mobile || '—',
        w.loan_number || '—',
        w.coupon_id || '—',
        w.prize_name || '—',
        w.shop_name || '—',
        w.winner_location_name || w.location_name || selectedWinnersBatch.scope_name || '—',
        w.bsm_name || '—',
        w.asm_name || '—',
        w.rsm_name || '—',
        w.zsm_name || '—',
        batchId,
        candidatesHash,
        winnersHash
      ]);
      await exportToExcel({
        filename,
        sheetName: 'Batch Winners',
        title: `B.J. DHANLAKSHMI MAHAEVENTS — BATCH WINNERS (${batchId})`,
        subtitle: `Scope: ${selectedWinnersBatch.scope_name || '—'} | Batch ID: ${batchId} | Candidates Hash: ${candidatesHash} | Winners Hash: ${winnersHash}`,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Customer Name', width: 24 },
          { header: 'Mobile', width: 15, align: 'center' },
          { header: 'Loan Number', width: 18, align: 'center' },
          { header: 'Coupon ID', width: 20, align: 'center' },
          { header: 'Prize Won', width: 22 },
          { header: 'Retailer / Shop', width: 24 },
          { header: 'Location', width: 20 },
          { header: levelLabel('BSM'), width: 20 },
          { header: levelLabel('ASM'), width: 20 },
          { header: levelLabel('RSM'), width: 20 },
          { header: levelLabel('ZSM'), width: 20 },
          { header: 'Batch ID', width: 28, align: 'center' },
          { header: 'Candidates Hash (SHA-256)', width: 40 },
          { header: 'Winners Hash (SHA-256)', width: 40 }
        ],
        rows
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export batch winners');
    } finally {
      setExportingBatchWinnersExcel(false);
    }
  };

  // 3c. Fetch Completed Draw History (for Previous Draws modal)
  const fetchCompletedHistory = useCallback(async (searchQuery = '') => {
    setLoadingCompletedDraws(true);
    try {
      const token = getAuthToken();
      let url = `/api/draw/history?status=COMPLETED&limit=100`;
      if (selectedZsmId) url += `&zsmId=${selectedZsmId}`;
      if (searchQuery.trim()) url += `&search=${encodeURIComponent(searchQuery.trim())}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.success) {
        setCompletedDrawsList(data.history || []);
      } else {
        setCompletedDrawsList([]);
      }
    } catch (err) {
      console.error('Error fetching completed draw history:', err);
      setCompletedDrawsList([]);
    } finally {
      setLoadingCompletedDraws(false);
    }
  }, [selectedZsmId]);

  const handleSelectHistoricalDraw = (batch: any) => {
    setHistoryModalOpen(false);
    setSelectedWinnersBatch(null);
    handleViewCompletedBatch(
      batch.batch_id,
      batch.scope_name,
      {
        draw_level: batch.draw_level,
        completed_at: batch.completed_at || batch.created_at,
        is_latest: Boolean(batch.is_latest),
        is_historical: true
      }
    );
  };

  const filteredCompletedDraws = useMemo(() => {
    let list = completedDrawsList;
    if (historyLevelFilter !== 'ALL') {
      list = list.filter((b) => b.draw_level === historyLevelFilter);
    }
    if (historySearchQuery.trim()) {
      const q = historySearchQuery.toLowerCase().trim();
      list = list.filter((b) => {
        const matchScope = b.scope_name && b.scope_name.toLowerCase().includes(q);
        const matchBatch = b.batch_id && b.batch_id.toLowerCase().includes(q);
        const matchPrize = b.prize_summary && b.prize_summary.toLowerCase().includes(q);
        return Boolean(matchScope || matchBatch || matchPrize);
      });
    }
    return list;
  }, [completedDrawsList, historyLevelFilter, historySearchQuery]);

  // 5. Execute Draw Navigation: Opens Full-Screen Draw Control Room in a new tab
  const handleExecuteDraw = (scopeId: number) => {
    // 1. Preserve authentication across tabs by syncing to localStorage
    try {
      const adminToken = sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || localStorage.getItem('token') || '';
      const adminUser = sessionStorage.getItem('admin') || localStorage.getItem('admin') || '';
      const adminId = sessionStorage.getItem('admin_id') || localStorage.getItem('admin_id') || '';
      if (adminToken) {
        localStorage.setItem('admin_token', adminToken);
        localStorage.setItem('token', adminToken);
      }
      if (adminUser) localStorage.setItem('admin', adminUser);
      if (adminId) localStorage.setItem('admin_id', adminId);
    } catch (err) {
      console.warn('Storage sync error:', err);
    }

    // 2. Open /admin/live-screen in a targeted new tab (prevents duplicate sessions)
    const params = new URLSearchParams();
    if (selectedLevel) params.set('drawLevel', selectedLevel);
    if (selectedZsmId) params.set('zsmId', String(selectedZsmId));
    if (scopeId) params.set('scopeId', String(scopeId));

    const controlRoomUrl = `/admin/live-screen?${params.toString()}`;
    window.open(controlRoomUrl, 'dhanlakshmi_draw_control_room');
  };

  // 6. View or Resume a Completed / In-Progress Batch directly
  const handleViewCompletedBatch = async (
    batchId: string,
    scopeName?: string,
    batchMeta?: {
      draw_level?: string;
      completed_at?: string;
      is_latest?: boolean;
      is_historical?: boolean;
    }
  ) => {
    setLoading(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/batch/winners?batchId=${encodeURIComponent(batchId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const winners = data.winners || [];
        // Group winners by prize
        const prizeGroupsMap = new Map<number, any>();
        for (const w of winners) {
          if (!prizeGroupsMap.has(w.prize_id)) {
            prizeGroupsMap.set(w.prize_id, {
              prize_id: w.prize_id,
              prize_name: w.prize_name,
              prize_tier: w.prize_tier,
              prize_image: w.prize_image || null,
              quantity: 0,
              winners: []
            });
          }
          const grp = prizeGroupsMap.get(w.prize_id);
          grp.quantity += 1;
          grp.winners.push(w);
        }
        const groupedByPrize = Array.from(prizeGroupsMap.values());

        const batchInfo = data.batch || null;
        const detectedLevel = (batchMeta?.draw_level || batchInfo?.draw_level || winners[0]?.draw_level || selectedLevel) as DrawLevel;
        const scopeNameResolved = scopeName || batchInfo?.scope_name || winners[0]?.location_name || 'Completed Draw Scope';
        const totalCountResolved = batchInfo?.total_winners_count !== undefined ? Number(batchInfo.total_winners_count) : winners.length;
        const completedAtResolved = batchMeta?.completed_at || batchInfo?.completed_at;

        const loadedBatch = {
          batch_id: batchId,
          draw_level: detectedLevel,
          scope_name: scopeNameResolved,
          scope_id: batchInfo?.scope_id || 0,
          total_winners_count: totalCountResolved,
          revealed_winners_count: winners.length,
          winners: winners,
          grouped_by_prize: groupedByPrize,
          completed_at: completedAtResolved,
          is_latest: batchMeta?.is_latest,
          candidates_hash: data.candidates_hash || batchInfo?.candidates_hash || null,
          winners_hash: data.winners_hash || batchInfo?.winners_hash || null,
          algorithm_version: data.algorithm_version || batchInfo?.algorithm_version || null
        };
        activeBatchRef.current = loadedBatch;
        setActiveBatch(loadedBatch);
        setIsHistoricalViewBatch(batchMeta?.is_historical ?? true);
        setRevealedWinnersList(winners);
        setBatchCompleted(true);
        setWinnerRevealed(true);
        setIsSpinning(false);

        // Update URL search params to preserve current batch and tab (viewing completed winners)
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          if (!next.get('tab')) {
            next.set('tab', batchMeta?.is_historical ? 'history' : 'draws');
          }
          next.set('batchId', batchId);
          next.delete('view'); // Not wheel stage
          return next;
        });
      } else {
        alert(data.message || 'Failed to fetch batch winners.');
      }
    } catch (err) {
      console.error(err);
      alert('Network error loading batch winners.');
    } finally {
      setLoading(false);
    }
  };

  // Synchronize URL search params (tab, batchId, level, zsmId) with component state
  useEffect(() => {
    const urlTab = searchParams.get('tab');
    if (urlTab === 'history' && activeMainTab !== 'HISTORY') {
      setActiveMainTab('HISTORY');
    } else if (urlTab === 'draws' && activeMainTab !== 'DRAWS') {
      setActiveMainTab('DRAWS');
    }

    const urlLevel = searchParams.get('level')?.toUpperCase();
    if (urlLevel && ['BSM', 'ASM', 'RSM', 'ZSM'].includes(urlLevel) && selectedLevel !== urlLevel) {
      setSelectedLevel(urlLevel as DrawLevel);
    }

    const urlZsm = Number(searchParams.get('zsmId'));
    if (urlZsm > 0 && selectedZsmId !== urlZsm) {
      setSelectedZsmId(urlZsm);
    }
  }, [searchParams, activeMainTab, selectedLevel, selectedZsmId]);

  // 6b. Load Batch in Stationary Wheel Stage (for direct URL or browser refresh on ?view=wheel)
  const handleLoadWheelBatch = async (batchId: string) => {
    setLoading(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/batch/winners?batchId=${encodeURIComponent(batchId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const winners = data.winners || [];
        const prizeGroupsMap = new Map<number, any>();
        for (const w of winners) {
          if (!prizeGroupsMap.has(w.prize_id)) {
            prizeGroupsMap.set(w.prize_id, {
              prize_id: w.prize_id,
              prize_name: w.prize_name,
              prize_tier: w.prize_tier,
              prize_image: w.prize_image || null,
              quantity: 0,
              winners: []
            });
          }
          const grp = prizeGroupsMap.get(w.prize_id);
          grp.quantity += 1;
          grp.winners.push(w);
        }
        const groupedByPrize = Array.from(prizeGroupsMap.values());
        const batchInfo = data.batch || null;
        const detectedLevel = (batchInfo?.draw_level || winners[0]?.draw_level || selectedLevel) as DrawLevel;
        const scopeNameResolved = batchInfo?.scope_name || winners[0]?.location_name || 'Lucky Draw Scope';
        const totalCountResolved = batchInfo?.total_winners_count !== undefined ? Number(batchInfo.total_winners_count) : winners.length;

        let segments = data.wheel_segments || [];
        let winIdx = typeof data.winning_index === 'number' ? data.winning_index : 0;
        if (!segments || segments.length === 0) {
          const topWinner = winners[0];
          if (topWinner) {
            segments = winners.slice(0, 12).map((w: any, idx: number) => ({
              id: `${w.coupon_id}_${idx}`,
              couponId: w.coupon_id,
              customerName: w.customer_name || 'Customer',
              shopName: w.shop_name || 'Shop',
              loanNumber: w.loan_number && String(w.loan_number).trim() ? String(w.loan_number).trim() : null,
              color: idx % 2 === 0 ? '#1a5fb4' : '#c8962e'
            }));
          }
        }

        const loadedBatch = {
          batch_id: batchId,
          draw_level: detectedLevel,
          scope_name: scopeNameResolved,
          scope_id: batchInfo?.scope_id || 0,
          total_winners_count: totalCountResolved,
          revealed_winners_count: winners.length,
          winners: winners,
          grouped_by_prize: groupedByPrize,
          completed_at: batchInfo?.completed_at
        };

        activeBatchRef.current = loadedBatch;
        setActiveBatch(loadedBatch);
        setRevealedWinnersList(winners);
        setWheelSegments(segments);
        setWinningIndex(winIdx);
        setWinnerRevealed(false);
        setBatchCompleted(false);
        setIsSpinning(false); // Wheel remains stationary until manual spin
        setIsHistoricalViewBatch(false);
      } else {
        alert(data.message || 'Failed to load wheel draw batch.');
      }
    } catch (err) {
      console.error(err);
      alert('Network error loading wheel draw batch.');
    } finally {
      setLoading(false);
    }
  };

  // Direct access or refresh with ?batchId=... in URL, and cleanup when batchId is removed
  useEffect(() => {
    if (isExitingBatchRef.current) return;

    const urlBatchId = searchParams.get('batchId');
    const urlView = searchParams.get('view');

    if (urlBatchId) {
      previousUrlBatchIdRef.current = urlBatchId;

      if (urlView === 'wheel') {
        // Active wheel view: stationary until manual spin
        if (
          (activeBatch && activeBatch.batch_id === urlBatchId && !batchCompleted) ||
          (activeBatchRef.current && activeBatchRef.current.batch_id === urlBatchId && !batchCompleted)
        ) {
          return;
        }
        handleLoadWheelBatch(urlBatchId);
      } else {
        // Completed batch announcement view
        if (!activeBatch || activeBatch.batch_id !== urlBatchId || !batchCompleted) {
          const isHistoryTab = searchParams.get('tab') === 'history';
          handleViewCompletedBatch(urlBatchId, undefined, { is_historical: isHistoryTab });
        }
      }
    } else {
      // If URL has no batchId, only clear if we previously had a batchId that was removed by navigation,
      // or if viewing an archival historical batch without URL batchId parameter
      if (previousUrlBatchIdRef.current || isHistoricalViewBatch) {
        previousUrlBatchIdRef.current = null;
        activeBatchRef.current = null;
        if (activeBatch) {
          setActiveBatch(null);
          setBatchCompleted(false);
          setWinnerRevealed(false);
          setRevealedWinnersList([]);
          setIsHistoricalViewBatch(false);
        }
      }
    }
  }, [searchParams, activeBatch, batchCompleted, isHistoricalViewBatch]);

  // 7. Complete an existing in-progress batch with a single action
  const handleResumeOrCompleteBatch = async (scopeId: number) => {
    setLoading(true);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/batch/execute-complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          drawLevel: selectedLevel,
          zsmId: selectedZsmId,
          scopeId: scopeId
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const newBatch = {
          batch_id: data.batch_id,
          draw_level: data.draw_level,
          scope_name: data.scope_name,
          scope_id: data.scope_id,
          total_winners_count: data.total_winners_count,
          revealed_winners_count: data.total_winners_count,
          winners: data.winners,
          grouped_by_prize: data.grouped_by_prize || []
        };
        activeBatchRef.current = newBatch;
        setActiveBatch(newBatch);
        setRevealedWinnersList(data.winners || []);
        setWheelSegments(data.wheel_segments || []);
        setWinningIndex(data.winning_index ?? 0);
        setWinnerRevealed(false);
        setBatchCompleted(false);
        setIsSpinning(false); // Do not auto-spin on resume: stationary until operator clicks
        setIsHistoricalViewBatch(false);

        // Maintain view=wheel in searchParams
        if (data.batch_id) {
          previousUrlBatchIdRef.current = data.batch_id;
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set('tab', 'draws');
            next.set('batchId', data.batch_id);
            next.set('view', 'wheel');
            return next;
          }, { replace: true });
        }
      } else {
        alert(data.message || 'Failed to complete batch.');
        fetchScopes();
      }
    } catch (err: any) {
      console.error(err);
      alert('Error completing batch.');
    } finally {
      setLoading(false);
    }
  };

  // 7b. Trigger 25-second spin on demand and sync with Live Screen
  const handleTriggerBatchSpin = async () => {
    if (isSpinning || batchCompleted || !activeBatch) return;
    setIsSpinning(true);
    try {
      const token = getAuthToken();
      await fetch('/api/draw/batch/spin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          batchId: activeBatch.batch_id,
          scopeName: activeBatch.scope_name,
          scopeId: activeBatch.scope_id,
          totalWinnersCount: activeBatch.total_winners_count,
          wheelSegments,
          winningIndex,
          featuredWinner: revealedWinnersList[winningIndex] || revealedWinnersList[0] || null
        })
      });
    } catch (err) {
      console.error('Failed to notify live screen of spin:', err);
    }
  };

  // Helper to return from completed announcement screen to Draws overview (Conduct Draws view)
  const handleBackToDraws = useCallback(() => {
    isExitingBatchRef.current = true;
    previousUrlBatchIdRef.current = null;
    activeBatchRef.current = null;

    setActiveBatch(null);
    setIsSpinning(false);
    setWheelSegments([]);
    setWinningIndex(0);
    setRevealedWinnersList([]);
    setWinnerRevealed(false);
    setBatchCompleted(false);
    setActionMessage('');
    setIsHistoricalViewBatch(false);
    setHistoryModalOpen(false);
    setSelectedWinnersBatch(null);
    setSelectedSnapshotBatch(null);
    setActiveMainTab('DRAWS');

    const next = new URLSearchParams(searchParams);
    next.delete('batchId');
    next.delete('view');
    next.set('tab', 'draws');

    setSearchParams(next);
    navigate(`/admin/draws?${next.toString()}`, { replace: true });

    fetchScopes();

    // Reset guard after navigation settles
    setTimeout(() => {
      isExitingBatchRef.current = false;
    }, 400);
  }, [fetchScopes, navigate, searchParams, setSearchParams]);

  // Helper to fully clear active batch and draw animation state (Back to Scopes / Conduct Draws)
  const handleClearActiveBatch = useCallback(() => {
    handleBackToDraws();
  }, [handleBackToDraws]);

  // Helper to return from completed announcement screen to draw history view
  const handleBackToHistory = useCallback(() => {
    isExitingBatchRef.current = true;
    previousUrlBatchIdRef.current = null;

    setActiveBatch(null);
    setIsSpinning(false);
    setWheelSegments([]);
    setWinningIndex(0);
    setRevealedWinnersList([]);
    setWinnerRevealed(false);
    setBatchCompleted(false);
    setActionMessage('');
    setIsHistoricalViewBatch(false);
    setHistoryModalOpen(false);
    setSelectedWinnersBatch(null);
    setSelectedSnapshotBatch(null);
    setActiveMainTab('HISTORY');

    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('batchId');
      next.set('tab', 'history');
      return next;
    });

    fetchHistory();
  }, [fetchHistory, setSearchParams]);

  // 8. Wheel Spin End Callback (marks completed state and triggers celebration)
  const handleSpinEnd = (winnerSegment: WheelSegment) => {
    setIsSpinning(false);
    setWinnerRevealed(true);
    setBatchCompleted(true);
    setIsHistoricalViewBatch(false);

    if (activeBatch) {
      if ((!revealedWinnersList || revealedWinnersList.length === 0) && activeBatch.winners) {
        setRevealedWinnersList(activeBatch.winners);
      }
      if (activeBatch.batch_id) {
        previousUrlBatchIdRef.current = activeBatch.batch_id;
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          next.set('tab', 'draws');
          next.set('batchId', activeBatch.batch_id);
          next.delete('view'); // Wheel spin finished -> remove view=wheel to display post-draw winners announcement
          return next;
        }, { replace: true });
      }
    }

    fetchHistory();
  };

  // Scopes eligible for draw (not locked and not completed, or currently in progress)
  const eligibleScopes = useMemo(() => {
    return scopes.filter((s) => s.is_eligible || Boolean(s.active_batch));
  }, [scopes]);

  // Scopes excluded from draw (below threshold, already completed, or ineligible)
  const excludedScopes = useMemo(() => {
    return scopes.filter((s) => !s.is_eligible && !s.active_batch);
  }, [scopes]);

  // Main displayed scopes: By default shows eligible locations
  const filteredScopes = useMemo(() => {
    return eligibleScopes.filter((s) => {
      const matchesSearch =
        searchQuery === '' || s.scope_name.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesSearch;
    });
  }, [eligibleScopes, searchQuery]);

  // Active batch recovery banner check
  const activeBatchScope = useMemo(() => {
    return scopes.find((s) => s.active_batch && s.active_batch.status === 'IN_PROGRESS');
  }, [scopes]);

  // Location participants filtered by search query
  const filteredLocationParticipants = useMemo(() => {
    if (!participantSearchQuery.trim()) return locationParticipants;
    const q = participantSearchQuery.toLowerCase().trim();
    return locationParticipants.filter((p) => {
      const matchName = p.customer_name && p.customer_name.toLowerCase().includes(q);
      const matchMobile =
        (p.customer_mobile && p.customer_mobile.includes(q)) ||
        (p.masked_mobile && p.masked_mobile.toLowerCase().includes(q));
      const matchLoan = p.loan_number && String(p.loan_number).toLowerCase().includes(q);
      const matchShop = p.shop_name && p.shop_name.toLowerCase().includes(q);
      const matchCoupon =
        Array.isArray(p.coupon_codes) && p.coupon_codes.some((c) => c.toLowerCase().includes(q));
      return Boolean(matchName || matchMobile || matchLoan || matchShop || matchCoupon);
    });
  }, [locationParticipants, participantSearchQuery]);

  // ── RENDER HELPER: PREVIOUS DRAWS / WINNERS HISTORY MODAL ──
  const renderPreviousDrawsModal = () => {
    if (!historyModalOpen) return null;
    return (
      <div className="ld-modal-overlay" onClick={() => setHistoryModalOpen(false)}>
        <div
          className="ld-modal-dialog max-w-4xl w-full max-h-[90vh] bg-white rounded-3xl shadow-2xl border-2 border-[#C79A3B]/40 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Premium Header */}
          <div className="p-6 bg-gradient-to-r from-[#0B1F3A] via-[#0F2A4A] to-[#0B1F3A] text-white shrink-0 relative border-b border-[#C79A3B]/30">
            <button
              onClick={() => setHistoryModalOpen(false)}
              className="absolute right-5 top-5 p-2 rounded-xl text-white/70 hover:text-white hover:bg-white/10 transition cursor-pointer"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-[#C79A3B]/20 border border-[#C79A3B]/50 flex items-center justify-center text-[#F5D77F]">
                <History className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[11px] font-bold text-[#F5D77F] uppercase tracking-wider block">
                  B.J. Dhanlakshmi Mahaevents • Official Archives
                </span>
                <h2 className="text-xl sm:text-2xl font-black text-white">
                  Previous Draw Winners History
                </h2>
              </div>
            </div>
            <p className="text-xs text-slate-300 max-w-2xl">
              Select any previously completed lucky draw to view its full official winner announcement, allocated prizes, verified loan numbers, and store details.
            </p>

            {/* Filters & Search Row */}
            <div className="mt-4 pt-4 border-t border-white/10 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              {/* Search Bar */}
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearchQuery}
                  onChange={(e) => setHistorySearchQuery(e.target.value)}
                  placeholder="Search by territory, location, or batch ID..."
                  className="w-full pl-9 pr-3 py-2 bg-white/10 border border-white/20 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:border-[#C79A3B] transition"
                />
              </div>

              {/* Draw Level Filter */}
              <div className="flex items-center gap-1.5 shrink-0 overflow-x-auto pb-1 sm:pb-0">
                {(['ALL', 'BSM', 'ASM', 'RSM', 'ZSM'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    onClick={() => setHistoryLevelFilter(lvl)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${historyLevelFilter === lvl
                      ? 'bg-[#C79A3B] text-[#0B1F3A] shadow-xs'
                      : 'bg-white/10 text-white/80 hover:bg-white/20'
                      }`}
                  >
                    {lvl === 'ALL' ? 'All Levels' : levelLabel(lvl)}
                  </button>
                ))}
                <button
                  onClick={() => fetchCompletedHistory(historySearchQuery)}
                  className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition cursor-pointer ml-1"
                  title="Refresh completed draws list"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingCompletedDraws ? 'animate-spin text-[#F5D77F]' : ''}`} />
                </button>
              </div>
            </div>
          </div>

          {/* Draw List Content */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3.5 bg-slate-50/60">
            {loadingCompletedDraws ? (
              <div className="py-20 text-center space-y-3">
                <RotateCw className="w-9 h-9 text-[#1a5fb4] animate-spin mx-auto" />
                <p className="text-sm font-semibold text-slate-600">
                  Loading completed draw history from database...
                </p>
              </div>
            ) : filteredCompletedDraws.length === 0 ? (
              <div className="py-16 text-center space-y-3 bg-white rounded-2xl border border-dashed border-slate-300 p-8">
                <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mx-auto text-slate-400">
                  <History className="w-6 h-6" />
                </div>
                <h4 className="text-base font-bold text-slate-800">No Completed Draws Found</h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  {historySearchQuery
                    ? `No completed draw batches match "${historySearchQuery}". Try adjusting your search or level filter.`
                    : 'There are no completed lucky draw batches recorded in the database yet.'}
                </p>
              </div>
            ) : (
              filteredCompletedDraws.map((batch) => {
                const isLatest = Boolean(batch.is_latest);
                return (
                  <div
                    key={batch.id || batch.batch_id}
                    className={`bg-white rounded-2xl p-4 sm:p-5 border transition hover:shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4 ${isLatest
                      ? 'border-[#C79A3B] ring-2 ring-[#C79A3B]/20 bg-gradient-to-r from-amber-50/30 via-white to-white'
                      : 'border-slate-200 hover:border-slate-300'
                      }`}
                  >
                    {/* Left Info */}
                    <div className="space-y-2 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md text-[11px] font-extrabold bg-[#0B1F3A] text-[#F5D77F] uppercase tracking-wider shadow-xs">
                          {levelLabel(batch.draw_level)} Level
                        </span>

                        {isLatest && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-gradient-to-r from-amber-500 to-yellow-500 text-white shadow-xs">
                            <Crown className="w-3 h-3 text-white" />
                            <span>LATEST COMPLETED DRAW</span>
                          </span>
                        )}

                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          ✓ Completed
                        </span>

                        <span className="text-xs font-mono text-slate-400">
                          {batch.batch_id}
                        </span>
                      </div>

                      <div className="flex items-baseline gap-2">
                        <h3 className="text-lg font-black text-slate-900 truncate" title={batch.scope_name}>
                          {batch.scope_name}
                        </h3>
                      </div>

                      {/* Prize Summary snippet */}
                      {batch.prize_summary ? (
                        <p className="text-xs text-slate-600 line-clamp-2">
                          <strong className="text-slate-800">Prizes: </strong>
                          {batch.prize_summary}
                        </p>
                      ) : null}

                      {/* Meta: date, winners count */}
                      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 pt-1">
                        <span className="flex items-center gap-1 font-medium">
                          <Calendar className="w-3.5 h-3.5 text-[#C79A3B]" />
                          <span>
                            {new Date(batch.completed_at || batch.created_at).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              dateStyle: 'medium',
                              timeStyle: 'short'
                            })}
                          </span>
                        </span>

                        <span className="flex items-center gap-1 font-semibold text-emerald-700">
                          <Award className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{countNoun(batch.actual_winners_count || batch.total_winners_count, 'Winner', 'Winners')} Allocated</span>
                        </span>
                      </div>
                    </div>

                    {/* Right Action */}
                    <div className="shrink-0 flex items-center gap-2 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
                      <button
                        onClick={() => handleSelectHistoricalDraw(batch)}
                        className="w-full md:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#0B1F3A] to-[#154e96] hover:from-[#0F2A4A] hover:to-[#1a5fb4] text-[#F5D77F] text-xs font-bold transition shadow-md flex items-center justify-center gap-2 cursor-pointer hover:scale-[1.02]"
                      >
                        <Trophy className="w-4 h-4 text-[#C79A3B]" />
                        <span>View Winners</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#F5D77F]" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Modal Footer */}
          <div className="p-4 bg-white border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing {filteredCompletedDraws.length} completed lucky draw{filteredCompletedDraws.length === 1 ? '' : 's'}
            </span>
            <button
              onClick={() => setHistoryModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  };

  // ── RENDER HELPER: REVERT DRAW CONFIRMATION MODAL ──
  const renderRevertModal = () => {
    if (!revertModalOpen || !batchToRevert) return null;
    return (
      <div
        className="ld-modal-overlay"
        onClick={() => !reverting && setRevertModalOpen(false)}
      >
        <div
          className="ld-modal-dialog max-w-xl w-full p-6 sm:p-8 space-y-6 border-red-200"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Close Button */}
          {!reverting && (
            <button
              onClick={() => setRevertModalOpen(false)}
              className="absolute right-6 top-6 p-2 rounded-full text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
            >
              <X className="w-5 h-5" />
            </button>
          )}

          {/* Modal Header */}
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-1 text-xs font-black rounded-lg bg-red-50 text-red-700 border border-red-200 uppercase tracking-wider">
                ⚠️ Administrative Action
              </span>
              <span className="text-xs font-mono text-[#6b7280]">
                {batchToRevert.batch_id || batchToRevert.id}
              </span>
            </div>
            <h3 className="text-2xl font-black text-red-900 mt-1.5 flex items-center gap-2">
              <RotateCcw className="w-6 h-6 text-red-600" />
              <span>Revert Draw Batch</span>
            </h3>
            <p className="text-xs text-[#6b7280] mt-1">
              Safely undo an existing draw batch, restore prize inventory, and reinstate customer eligibility.
            </p>
          </div>

          {/* Batch Details Summary */}
          <div className="p-4 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee] space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-[#6b7280]">Batch ID:</span>
              <strong className="font-mono text-[#0f2040]">{batchToRevert.batch_id || batchToRevert.id}</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6b7280]">Scope / Location:</span>
              <strong className="text-[#0f2040]">{batchToRevert.scope_name || 'Standard Scope'}</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6b7280]">Draw Level:</span>
              <strong className="text-[#0f2040]">{batchToRevert.draw_level} Level</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6b7280]">Winner Count:</span>
              <strong className="text-red-700">
                {batchToRevert.revealed_winners_count !== undefined && batchToRevert.total_winners_count !== undefined
                  ? `${batchToRevert.revealed_winners_count} Revealed / ${batchToRevert.total_winners_count} Total`
                  : countNoun(batchToRevert.total_winners_count || 0, 'Winner', 'Winners')}
              </strong>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6b7280]">Current Status:</span>
              <span className="font-bold text-[#0f2040]">{batchToRevert.status || 'IN_PROGRESS'}</span>
            </div>
          </div>

          {/* High Impact Warning Alert */}
          <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 space-y-2">
            <div className="flex items-center gap-2 font-bold text-red-900 text-sm">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
              <span>Important Consequences of Reverting:</span>
            </div>
            <ul className="list-disc pl-5 space-y-1 text-red-700">
              <li>
                All winners assigned in this batch will be <strong>moved to the archived revert history table (<code>winners_reverted</code>)</strong>,
                preserving the audit and cryptographic proof while reinstating coupon &amp; customer eligibility for subsequent draws.
              </li>
              <li>
                All drawn prize quantities will be <strong>restored to available inventory</strong>.
              </li>
              <li>
                The public Live Broadcast screen will be <strong>cleared immediately</strong>.
              </li>
              <li>
                An immutable audit entry will be logged into <code>draw_audits</code> with your admin credentials.
              </li>
            </ul>
          </div>

          {/* Reason Input */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[#0f2040] flex items-center justify-between">
              <span>Reason for Revert (Audit Trail):</span>
              <span className="text-[10px] text-[#6b7280] font-normal">Recorded in permanent audit log</span>
            </label>
            <textarea
              value={revertReason}
              onChange={(e) => setRevertReason(e.target.value)}
              placeholder="e.g., Test run, accidental trigger, corrected parameters, rescheduled draw"
              rows={2}
              className="w-full px-3.5 py-2 border border-[#e4e7ee] rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-red-500 resize-none text-[#0f2040]"
              disabled={reverting}
            />
          </div>

          {/* Error Message if any */}
          {revertError && (
            <div className="p-3 bg-red-100 border border-red-300 text-red-800 rounded-xl text-xs font-semibold">
              {revertError}
            </div>
          )}

          {/* Confirmation Checkbox */}
          <label className="flex items-start gap-3 cursor-pointer text-xs text-[#0f2040] pt-1">
            <input
              type="checkbox"
              checked={revertConfirmed}
              onChange={(e) => setRevertConfirmed(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-[#e4e7ee] text-red-600 focus:ring-red-500"
              disabled={reverting}
            />
            <span>
              I understand that reverting this draw will revoke announced/drawn winners and restore prize inventory.
              I authorize executing this revert transaction.
            </span>
          </label>

          {drawsLocked && (
            <div data-testid="draws-locked-banner" role="alert" className="flex items-center gap-2 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
              <Lock className="w-4 h-4 shrink-0" />
              <span>{DRAWS_LOCKED_UI_MESSAGE}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              onClick={() => setRevertModalOpen(false)}
              disabled={reverting}
              className="ld-btn-secondary"
            >
              Cancel
            </button>

            <button
              onClick={handleExecuteRevert}
              disabled={!revertConfirmed || reverting || Boolean(drawsLocked)}
              className="ld-btn-danger-solid"
            >
              {reverting ? (
                <>
                  <RotateCw className="w-4 h-4 animate-spin" />
                  <span>Reverting Batch...</span>
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4" />
                  <span>Confirm & Revert Draw</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    );
  };

  // Declared before the early return below: a hook after it changed the hook count when a batch
  // opened ("Rendered fewer hooks than expected"), which crashed ?batchId=..&view=wheel.
  const [workflowMode, setWorkflowMode] = useState<boolean>(() => {
    return searchParams.get('mode') !== 'legacy';
  });

  // Full-viewport wheel stage (same grid as the operator draw screen): wheel = largest circle that fits
  const legacyWheelStageRef = useRef<HTMLElement | null>(null);
  const legacyWheelContentRef = useRef<HTMLDivElement | null>(null);
  const { size: legacyWheelSize, symmetric: legacyWheelSymmetric } = useWheelFit(legacyWheelStageRef, legacyWheelContentRef, {
    active: Boolean(activeBatch) && !batchCompleted,
    allowSymmetric: true,
    hasRail: true,
    initial: 440,
  });

  // Render Draw Execution & Completed Winners Screen if batch is active
  if (activeBatch) {
    const allWinners = (revealedWinnersList && revealedWinnersList.length > 0)
      ? revealedWinnersList
      : (Array.isArray(activeBatch.winners) ? activeBatch.winners : []);
    const totalCount = Number(activeBatch.total_winners_count || allWinners.length || 0);
    const winnersCount = allWinners.length;

    // Filter winners based on search input
    const filteredWinners = allWinners.filter((w: any) => {
      if (!winnerFilterQuery.trim()) return true;
      const q = winnerFilterQuery.toLowerCase().trim();
      const matchName = w.customer_name && w.customer_name.toLowerCase().includes(q);
      const matchCoupon = w.coupon_id && w.coupon_id.toLowerCase().includes(q);
      const matchLoan = w.loan_number && String(w.loan_number).toLowerCase().includes(q);
      const matchShop = w.shop_name && w.shop_name.toLowerCase().includes(q);
      const matchPrize = w.prize_name && w.prize_name.toLowerCase().includes(q);
      return Boolean(matchName || matchCoupon || matchLoan || matchShop || matchPrize);
    });

    // Group winners by prize
    const groupedPrizeList = (() => {
      const groupsMap = new Map<number, { prize_id: number; prize_name: string; prize_tier?: number; prize_image?: string; winners: any[] }>();
      for (const w of filteredWinners) {
        const pId = w.prize_id ?? 0;
        if (!groupsMap.has(pId)) {
          groupsMap.set(pId, {
            prize_id: pId,
            prize_name: w.prize_name || 'Lucky Draw Prize',
            prize_tier: w.prize_tier,
            prize_image: w.prize_image,
            winners: []
          });
        }
        groupsMap.get(pId)!.winners.push(w);
      }
      return Array.from(groupsMap.values());
    })();

    // WHEEL STAGE: full viewport (header / wheel / action bar), no page scroll, scope name once (header)
    if (!batchCompleted) {
      const needsResume = !isSpinning && winnersCount === 0;
      return (
        <div
          className="dl-stage dl-stage-bg dl-screen-grid fixed inset-0 w-full text-white overflow-hidden select-none"
          data-level={activeBatch.draw_level}
          data-testid="legacy-wheel-stage"
        >
          {winnerRevealed && <Confetti />}

          <header className="dl-topbar h-16 shrink-0 px-3 sm:px-5 lg:px-10 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2 sm:gap-4 min-w-0">
              <span className="dl-badge dl-badge-accent shrink-0">
                {levelLabel(activeBatch.draw_level, 'upper')}<span className="hidden sm:inline">&nbsp;LEVEL</span>
              </span>
              <div className="flex items-center gap-2 min-w-0" style={{ color: 'var(--dl-text-hi)' }}>
                <MapPin className="w-5 h-5 shrink-0" style={{ color: 'var(--dl-gold-300)' }} />
                <span className="dl-display truncate" style={{ fontSize: 'var(--dl-fs-md)', fontWeight: 800 }} title={activeBatch.scope_name}>
                  {activeBatch.scope_name}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {!isSpinning && (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenRevert(activeBatch)}
                    className="dl-badge dl-badge-outline cursor-pointer h-10"
                    title="Undo and revert this draw batch"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span className="hidden sm:inline">Revert Draw</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClearActiveBatch}
                    className="dl-badge dl-badge-outline cursor-pointer h-10"
                  >
                    <span>Back to Scopes</span>
                  </button>
                </>
              )}
            </div>
          </header>

          {toastMessage && (
            <div className="fixed top-20 left-1/2 -translate-x-1/2 z-40 bg-emerald-600 text-white px-5 py-3 rounded-2xl shadow-lg flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-200 shrink-0" />
              <span className="text-sm font-bold">{toastMessage}</span>
              <button type="button" onClick={() => setToastMessage('')} className="p-1 rounded-lg hover:bg-white/20" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <main
            ref={legacyWheelStageRef}
            className="dl-screen-content min-h-0 flex flex-col items-center justify-center px-4 py-2 overflow-hidden"
          >
            <div
              ref={legacyWheelContentRef}
              className="flex flex-col items-center justify-center w-full max-w-[1440px]"
            >
              <div className="text-center mb-2 shrink-0 max-w-full">
                <span className="dl-eyebrow" style={{ color: 'var(--dl-accent)' }}>
                  {levelLabel(activeBatch.draw_level)} Level &middot; One Spin Draws {totalCount === 1 ? '1 Winner' : `All ${totalCount} Winners`}
                </span>
              </div>
              {needsResume ? (
                <div className="dl-panel p-6 text-center max-w-xl">
                  <p style={{ color: 'var(--dl-text-md)', fontSize: 'var(--dl-fs-sm)' }}>
                    This draw was interrupted before completion. Complete it in one safe transaction: all {totalCount} prizes
                    go to unique eligible customers and the wheel spins once.
                  </p>
                </div>
              ) : wheelSegments.length > 0 ? (
                <SpinWheel
                  segments={wheelSegments}
                  winningIndex={winningIndex}
                  isSpinning={isSpinning}
                  onSpinEnd={handleSpinEnd}
                  size={legacyWheelSize}
                  wheelSymmetric={legacyWheelSymmetric}
                  variant="broadcast"
                  prizeName={activeBatch.scope_name}
                  spinDurationMs={25000}
                  showSpinButton={false}
                  hideWinnerCallout={true}
                  showSlotMachine={true}
                  winningLoanNumber={wheelSegments[winningIndex]?.loanNumber || activeBatch?.winners?.[0]?.loan_number || null}
                  candidateLoanNumbers={wheelSegments.map(s => s.loanNumber).filter((num): num is string => Boolean(num))}
                  winnerCustomerName={wheelSegments[winningIndex]?.customerName || activeBatch?.winners?.[0]?.customer_name || null}
                />
              ) : (
                <div className="flex items-center justify-center" style={{ height: legacyWheelSize }}>
                  <RotateCw className="w-10 h-10 animate-spin" style={{ color: 'var(--dl-gold-300)' }} />
                </div>
              )}
            </div>
          </main>

          <div className="dl-action-bar dl-topbar">
            <div className="flex flex-col items-center justify-center shrink-0">
              {needsResume ? (
                <button
                  id="legacy-complete-draw-button"
                  type="button"
                  onClick={() => handleResumeOrCompleteBatch(activeBatch.scope_id)}
                  disabled={loading}
                  style={{ fontSize: 'var(--dl-fs-lg)', minWidth: 300 }}
                  className="dl-btn-gold px-12 py-4 cursor-pointer flex items-center justify-center gap-3"
                >
                  <PlayCircle className="w-7 h-7" />
                  <span>SPIN WHEEL &amp; COMPLETE DRAW</span>
                </button>
              ) : (
                <button
                  id="legacy-draw-button"
                  type="button"
                  onClick={handleTriggerBatchSpin}
                  disabled={isSpinning || wheelSegments.length === 0}
                  aria-hidden={isSpinning}
                  tabIndex={isSpinning ? -1 : undefined}
                  style={{ fontSize: 'var(--dl-fs-xl)', minWidth: 300 }}
                  className={`dl-btn-gold px-16 py-4 cursor-pointer flex items-center justify-center gap-3${isSpinning ? ' invisible pointer-events-none' : ''}`}
                >
                  <Play className="w-7 h-7" style={{ fill: 'currentColor' }} />
                  <span>DRAW</span>
                </button>
              )}
            </div>
          </div>

          {renderPreviousDrawsModal()}
          {renderRevertModal()}
        </div>
      );
    }

    return (
      <div className="min-h-screen w-full bg-[#f4f5f9] p-4 sm:p-6 lg:p-8 space-y-6">
        <div className="max-w-[1280px] mx-auto space-y-6 pb-12">
          {/* Toast Notification Banner */}
          {toastMessage && (
            <div className="bg-emerald-600 text-white px-6 py-4 rounded-2xl shadow-lg flex items-center justify-between gap-4 animate-fade-in">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-200 shrink-0" />
                <span className="text-sm font-bold">{toastMessage}</span>
              </div>
              <button
                onClick={() => setToastMessage('')}
                className="p-1 rounded-lg hover:bg-white/20 text-white/80 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 2. COMPLETED STATE: OFFICIAL POST-DRAW WINNERS ANNOUNCEMENT */}
          {batchCompleted && (
            <PostDrawWinnersAnnouncement
              batchId={activeBatch.batch_id}
              drawLevel={activeBatch.draw_level}
              scopeName={activeBatch.scope_name}
              totalWinnersCount={totalCount}
              winners={allWinners}
              onBackToDraws={handleBackToDraws}
              onBackToScopes={handleBackToDraws}
              onRevertDraw={() => handleOpenRevert(activeBatch)}
              showConfetti={winnerRevealed}
              onOpenHistory={() => {
                fetchCompletedHistory();
                setHistoryModalOpen(true);
              }}
              isHistoricalView={isHistoricalViewBatch}
              completedAt={activeBatch.completed_at}
              isLatestCompleted={Boolean(activeBatch.is_latest)}
              candidatesHash={activeBatch.candidates_hash}
              winnersHash={activeBatch.winners_hash}
            />
          )}

        </div>

        {/* Previous Draws & Revert Modals for active batch screens */}
        {renderPreviousDrawsModal()}
        {renderRevertModal()}
      </div>
    );
  }

  // Normal Dashboard Overview
  // --- Hierarchical Location-Wise Workflow (Default Primary Mode) ---
  if (workflowMode) {
    return (
      <HierarchicalDrawWorkflow
        onSwitchToLegacy={() => {
          setWorkflowMode(false);
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set('mode', 'legacy');
            return next;
          });
        }}
      />
    );
  }

  // Normal Dashboard Overview (Legacy Management View)
  return (
    <div className="min-h-screen w-full bg-[#f4f5f9] p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="max-w-[1280px] mx-auto space-y-6 pb-12">
        {/* Banner to switch back to Sequential Hierarchical Workflow */}
        <div className="bg-gradient-to-r from-[#0B1F3A] to-[#154e96] text-white p-4 rounded-2xl flex items-center justify-between shadow-lg">
          <div>
            <span className="font-black text-amber-300 text-sm block">SEQUENTIAL HIERARCHICAL DRAW WORKFLOW</span>
            <span className="text-xs text-slate-300">Modern controlled 4-stage draw ({levelLabel('BSM')} → {levelLabel('ASM')} → {levelLabel('RSM')} → {levelLabel('ZSM')})</span>
          </div>
          <button
            onClick={() => {
              setWorkflowMode(true);
              setSearchParams((prev) => {
                const next = new URLSearchParams(prev);
                next.delete('mode');
                return next;
              });
            }}
            className="px-4 py-2 bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs rounded-xl transition"
          >
            Launch Hierarchical Workflow
          </button>
        </div>
        {/* Toast Notification Banner */}
        {toastMessage && (
          <div className="bg-emerald-600 text-white px-6 py-4 rounded-2xl shadow-lg flex items-center justify-between gap-4 animate-fade-in">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-200 shrink-0" />
              <span className="text-sm font-bold">{toastMessage}</span>
            </div>
            <button
              onClick={() => setToastMessage('')}
              className="p-1 rounded-lg hover:bg-white/20 text-white/80 hover:text-white transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* PRIMARY PANEL: Header & 4 Level Cards */}
        <section className="ld-panel">
          <header className="ld-header">
            <div>
              <p className="ld-eyebrow">MAHAEVENTS LUCKY DRAW</p>
              <h1 className="ld-title">Lucky Draw Management</h1>
              <p className="ld-subtitle">Manage draw batches, prizes, and winner history.</p>
            </div>

            <div className="ld-controls">
              {/* Conduct Draws */}
              <button
                className={`ld-btn ${activeMainTab === 'DRAWS' ? 'border-[#1557B0]/40 bg-[#1557B0]/5 text-[#1557B0] font-bold' : ''}`}
                type="button"
                onClick={() => {
                  setActiveMainTab('DRAWS');
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('tab', 'draws');
                    next.delete('batchId');
                    next.delete('view');
                    return next;
                  });
                }}
                title="Conduct lucky draws"
              >
                <PlayCircle className="w-4 h-4 text-[#1557B0]" />
                <span>Conduct Draws</span>
              </button>

              {/* Utility Actions */}
              <button
                className="ld-btn"
                type="button"
                onClick={() => {
                  fetchCompletedHistory();
                  setHistoryModalOpen(true);
                }}
                title="Browse and view winners for previously completed lucky draws"
              >
                <History className="w-4 h-4 text-[#C79A3B]" />
                <span>Previous Draws</span>
              </button>

              <button
                className="ld-btn"
                type="button"
                onClick={() => handleOpenPrizes()}
                title={`View configured gifts for ${levelLabel(selectedLevel)} level draw`}
              >
                <Gift className="w-4 h-4 text-[#1557B0]" />
                View Gifts
              </button>

              {/* Scope/Filter: ZSM Selector */}
              <div className="ld-select-wrap">
                <Users className="w-4 h-4 text-slate-500 shrink-0" />
                <label htmlFor="zsm">{levelLabel('ZSM')}:</label>
                <select
                  id="zsm"
                  value={selectedZsmId}
                  onChange={(e) => {
                    const newZsm = Number(e.target.value);
                    setSelectedZsmId(newZsm);
                    setSearchParams((prev) => {
                      const next = new URLSearchParams(prev);
                      next.set('zsmId', String(newZsm));
                      return next;
                    });
                  }}
                >
                  {zsmList.map((z) => {
                    const label = z.display_label || diamondDisplayName(z.name, z.full_name);
                    return (
                      <option key={z.id} value={z.id}>
                        {label}
                      </option>
                    );
                  })}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none -ml-1" />
              </div>

              <AdminExcelExportButton
                onClick={activeMainTab === 'HISTORY' ? handleExportDrawHistoryExcel : handleExportDrawScopesExcel}
                loading={activeMainTab === 'HISTORY' ? exportingHistoryExcel : exportingScopesExcel}
                disabled={activeMainTab === 'HISTORY' ? historyBatches.length === 0 : scopes.length === 0}
                size="sm"
                label="Export Excel"
              />
            </div>
          </header>

          {/* 4 Draw Level Cards */}
          {activeMainTab === 'DRAWS' && (
            <div className="ld-levels" role="radiogroup" aria-label="Draw level">
              <button
                className="ld-level"
                role="radio"
                type="button"
                aria-checked={selectedLevel === 'BSM'}
                onClick={() => {
                  setSelectedLevel('BSM');
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('level', 'BSM');
                    return next;
                  });
                }}
              >
                <span className="ld-level-top">
                  <span className="ld-badge">{levelLabel('BSM')}</span>
                  <span className="ld-level-icons">
                    <Building2 className="w-4 h-4 text-[#1557B0]" />
                    {selectedLevel === 'BSM' ? (
                      <CheckCircle2 className="state text-[#1557B0]" />
                    ) : (
                      <div className="w-3.5 h-3.5 rounded-full border border-slate-300" />
                    )}
                  </span>
                </span>
                <h2 className="name">Location-wise Draw</h2>
                <p className="desc">Five coupon thresholds, 250 to 3000+</p>
              </button>

              <button
                className="ld-level"
                role="radio"
                type="button"
                aria-checked={selectedLevel === 'ASM'}
                onClick={() => {
                  setSelectedLevel('ASM');
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('level', 'ASM');
                    return next;
                  });
                }}
              >
                <span className="ld-level-top">
                  <span className="ld-badge">{levelLabel('ASM')}</span>
                  <span className="ld-level-icons">
                    <Award className="w-4 h-4 text-[#C79A3B]" />
                    {selectedLevel === 'ASM' ? (
                      <CheckCircle2 className="state text-[#1557B0]" />
                    ) : (
                      <div className="w-3.5 h-3.5 rounded-full border border-slate-300" />
                    )}
                  </span>
                </span>
                <h2 className="name">Gold Draw</h2>
                <p className="desc">Honda Activa</p>
              </button>

              <button
                className="ld-level"
                role="radio"
                type="button"
                aria-checked={selectedLevel === 'RSM'}
                onClick={() => {
                  setSelectedLevel('RSM');
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('level', 'RSM');
                    return next;
                  });
                }}
              >
                <span className="ld-level-top">
                  <span className="ld-badge">{levelLabel('RSM')}</span>
                  <span className="ld-level-icons">
                    <Trophy className="w-4 h-4 text-[#1557B0]" />
                    {selectedLevel === 'RSM' ? (
                      <CheckCircle2 className="state text-[#1557B0]" />
                    ) : (
                      <div className="w-3.5 h-3.5 rounded-full border border-slate-300" />
                    )}
                  </span>
                </span>
                <h2 className="name">Platinum Draw</h2>
                <p className="desc">Alto Car</p>
              </button>

              <button
                className="ld-level"
                role="radio"
                type="button"
                aria-checked={selectedLevel === 'ZSM'}
                onClick={() => {
                  setSelectedLevel('ZSM');
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('level', 'ZSM');
                    return next;
                  });
                }}
              >
                <span className="ld-level-top">
                  <span className="ld-badge">{levelLabel('ZSM')}</span>
                  <span className="ld-level-icons">
                    <Crown className="w-4 h-4 text-purple-600" />
                    {selectedLevel === 'ZSM' ? (
                      <CheckCircle2 className="state text-[#1557B0]" />
                    ) : (
                      <div className="w-3.5 h-3.5 rounded-full border border-slate-300" />
                    )}
                  </span>
                </span>
                <h2 className="name">Diamond Draw</h2>
                <p className="desc">117 Grand Prizes</p>
              </button>
            </div>
          )}
        </section>

        {/* DRAW HISTORY TAB VIEW */}
        {activeMainTab === 'HISTORY' && (
          <section className="ld-panel space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#e4e7ee] pb-4">
              <div>
                <h3 className="text-xl font-bold text-[#0f2040]">Draw Batches & Audit Trail</h3>
                <p className="text-xs text-[#6b7280] mt-1">
                  Audited record of all conducted draw batches with preserved snapshots of the exact rules applied.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={fetchHistory}
                  className="ld-btn-secondary"
                  title="Refresh History"
                >
                  <RefreshCw className="w-4 h-4 text-[#1a5fb4]" />
                  <span>Refresh History</span>
                </button>
                <AdminExcelExportButton
                  onClick={handleExportDrawHistoryExcel}
                  loading={exportingHistoryExcel}
                  disabled={historyBatches.length === 0}
                  size="sm"
                />
              </div>
            </div>

            {historyLoading ? (
              <div className="py-16 text-center text-[#6b7280]">
                <RotateCw className="w-8 h-8 animate-spin mx-auto mb-2 text-[#1a5fb4]" />
                <span className="text-xs font-semibold">Loading batch history...</span>
              </div>
            ) : historyBatches.length === 0 ? (
              <div className="py-16 text-center text-[#6b7280]">
                <History className="w-10 h-10 mx-auto mb-2 opacity-40 text-[#0f2040]" />
                <p className="text-sm font-bold text-[#0f2040]">No Draw Batches Conducted Yet</p>
                <p className="text-xs text-[#6b7280] mt-0.5">
                  Completed draw batches for this {levelLabel('ZSM')} will appear here with full rule snapshots.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border border-[#e4e7ee] rounded-2xl">
                <table className="ld-table">
                  <thead>
                    <tr>
                      <th>Batch ID</th>
                      <th>Level</th>
                      <th>Scope Name</th>
                      <th className="text-center">Coupons / Eligible</th>
                      <th className="text-center">Winners (Revealed/Total)</th>
                      <th className="text-center">Status</th>
                      <th>Date & Time</th>
                      <th className="text-center">Rule Snapshot</th>
                      <th className="text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyBatches.map((b) => {
                      const isEligibleForRevert = b.status === 'COMPLETED' || b.status === 'IN_PROGRESS';
                      const revertDisabledReason = b.status === 'FAILED'
                        ? 'Failed draws cannot be reverted'
                        : (b.is_reverted || b.status === 'REVERTED')
                          ? 'Already reverted'
                          : 'Not eligible for revert';

                      return (
                        <tr key={b.id || b.batch_id}>
                          <td className="font-mono font-bold text-[#0f2040]">{b.batch_id}</td>
                          <td>
                            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-[#f0f5fe] text-[#1a5fb4] border border-[#d0e1fd]">
                              {levelLabel(b.draw_level)}
                            </span>
                          </td>
                          <td className="font-bold text-[#0f2040]">{b.scope_name}</td>
                          <td className="text-center text-[#6b7280]">
                            {b.total_coupons} / {b.eligible_customers_count}
                          </td>
                          <td className="text-center font-bold">
                            <span className="text-emerald-700">{b.revealed_winners_count}</span>
                            <span className="text-[#6b7280]"> / {b.total_winners_count}</span>
                          </td>
                          <td className="text-center">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${b.status === 'COMPLETED'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : b.status === 'REVERTED'
                                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                                  : b.status === 'FAILED'
                                    ? 'bg-red-50 text-red-800 border-red-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                                }`}
                            >
                              {b.status}
                            </span>
                          </td>
                          <td className="text-[#6b7280] whitespace-nowrap">
                            {new Date(b.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                          </td>
                          <td className="text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              {b.status === 'COMPLETED' && (
                                <button
                                  onClick={() => handleSelectHistoricalDraw(b)}
                                  className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-[#0B1F3A] hover:bg-[#154e96] text-[#F5D77F] border border-[#C79A3B]/40 inline-flex items-center gap-1 transition shadow-xs cursor-pointer"
                                  title="Open full ceremonial winner announcement screen"
                                >
                                  <Trophy className="w-3.5 h-3.5 text-[#C79A3B]" />
                                  <span>Announcement</span>
                                </button>
                              )}
                              <button
                                onClick={() => handleOpenBatchWinners(b)}
                                className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-[#f0fdf4] hover:bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1 transition"
                                title="View winner assignments and loan numbers"
                              >
                                <Award className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Winners</span>
                              </button>
                              {b.rule_snapshot ? (
                                <button
                                  onClick={() => setSelectedSnapshotBatch(b)}
                                  className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-[#f8f9fc] hover:bg-[#f1f3f8] text-[#1a5fb4] border border-[#e4e7ee] inline-flex items-center gap-1 transition"
                                  title="Audit exact rules applied"
                                >
                                  <FileText className="w-3.5 h-3.5 text-[#1a5fb4]" />
                                  <span>Audit</span>
                                </button>
                              ) : null}
                            </div>
                          </td>
                          <td className="text-center whitespace-nowrap">
                            {isEligibleForRevert ? (
                              <button
                                onClick={() => handleOpenRevert(b)}
                                className="ld-btn-danger"
                                title={`Safely revert draw batch ${b.batch_id}`}
                              >
                                <RotateCcw className="w-3.5 h-3.5 text-red-600" />
                                <span>Revert Draw</span>
                              </button>
                            ) : (
                              <div className="inline-flex flex-col items-center">
                                <button
                                  disabled
                                  className="px-3 py-1.5 text-xs font-semibold rounded-xl bg-[#f1f3f8] text-[#9ca3af] border border-[#e4e7ee] cursor-not-allowed inline-flex items-center gap-1.5"
                                  title={revertDisabledReason}
                                >
                                  <RotateCcw className="w-3.5 h-3.5 text-[#9ca3af]" />
                                  <span>Revert Draw</span>
                                </button>
                                <span className="text-[10px] text-[#9ca3af] mt-0.5">{revertDisabledReason}</span>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Snapshot Modal */}
        {selectedSnapshotBatch && (
          <div className="ld-modal-overlay">
            <div className="ld-modal-dialog max-w-lg w-full p-6 space-y-4">
              <button
                onClick={() => setSelectedSnapshotBatch(null)}
                className="absolute right-4 top-4 p-2 rounded-full text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
              >
                <X className="w-5 h-5" />
              </button>
              <h4 className="font-black text-lg text-[#0f2040] flex items-center gap-2">
                <FileText className="w-5 h-5 text-[#1a5fb4]" />
                Preserved Rule Snapshot
              </h4>
              <div className="text-xs text-[#6b7280]">
                Batch: <span className="font-mono font-bold text-[#0f2040]">{selectedSnapshotBatch.batch_id}</span> ({selectedSnapshotBatch.scope_name})
              </div>
              <div className="p-4 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee] space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#6b7280]">Condition Applied:</span>
                  <strong className="text-[#0f2040]">{selectedSnapshotBatch.rule_snapshot?.condition_name || 'Standard'}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6b7280]">Total Gifts Configured:</span>
                  <strong className="text-[#0f2040]">{countNoun(selectedSnapshotBatch.rule_snapshot?.total_gifts || selectedSnapshotBatch.total_winners_count, 'Gift', 'Gifts')}</strong>
                </div>
              </div>
              {Array.isArray(selectedSnapshotBatch.rule_snapshot?.gift_breakdown) && (
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-[#0f2040]">Itemized Prize Breakdown:</span>
                  <div className="max-h-48 overflow-y-auto border border-[#e4e7ee] rounded-xl divide-y divide-[#f1f3f8] text-xs">
                    {selectedSnapshotBatch.rule_snapshot.gift_breakdown.map((g: any, i: number) => (
                      <div key={i} className="p-2.5 flex justify-between items-center hover:bg-[#f8f9fc]">
                        <span className="font-medium text-[#0f2040]">{g.name}</span>
                        <span className="font-bold text-[#0f2040] bg-[#f1f3f8] px-2 py-0.5 rounded">
                          Qty: {g.quantity}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="pt-2 text-right">
                <button
                  onClick={() => setSelectedSnapshotBatch(null)}
                  className="ld-btn-secondary"
                >
                  Close Audit
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Batch Winners Modal */}
        {selectedWinnersBatch && (
          <div className="ld-modal-overlay" onClick={() => setSelectedWinnersBatch(null)}>
            <div
              className="ld-modal-dialog max-w-3xl w-full max-h-[85vh] bg-white rounded-2xl shadow-2xl border border-[#e4e7ee] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Pinned Header */}
              <div className="p-4 sm:p-5 border-b border-[#e4e7ee] bg-white shrink-0 relative">
                <button
                  onClick={() => setSelectedWinnersBatch(null)}
                  className="absolute right-4 top-4 p-2 rounded-xl text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
                  title="Close (Esc)"
                >
                  <X className="w-5 h-5" />
                </button>
                <div className="pr-10">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="px-2.5 py-0.5 text-[11px] font-bold rounded-md bg-[#f0fdf4] text-emerald-800 border border-emerald-200 uppercase tracking-wider">
                      {levelLabel(selectedWinnersBatch.draw_level)} Level
                    </span>
                    <span className="text-xs font-mono text-[#6b7280]">
                      {selectedWinnersBatch.batch_id}
                    </span>
                  </div>
                  <h3 className="text-xl sm:text-2xl font-black text-[#0f2040]">
                    Winner Assignments & Loan Numbers
                  </h3>
                  <p className="text-xs text-[#6b7280] mt-0.5">
                    Location: <strong>{selectedWinnersBatch.scope_name}</strong> • Total Revealed:{' '}
                    <strong>{selectedWinnersBatch.revealed_winners_count || selectedWinnersBatch.total_winners_count}</strong>
                  </p>
                  {(selectedWinnersBatch.candidates_hash || selectedWinnersBatch.winners_hash) && (
                    <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] font-mono text-[#4b5563]">
                      {selectedWinnersBatch.candidates_hash && (
                        <span className="px-2 py-0.5 bg-[#f8f9fc] border border-[#e4e7ee] rounded" title={selectedWinnersBatch.candidates_hash}>
                          Candidates SHA-256: {String(selectedWinnersBatch.candidates_hash).slice(0, 16)}…
                        </span>
                      )}
                      {selectedWinnersBatch.winners_hash && (
                        <span className="px-2 py-0.5 bg-[#f8f9fc] border border-[#e4e7ee] rounded" title={selectedWinnersBatch.winners_hash}>
                          Winners SHA-256: {String(selectedWinnersBatch.winners_hash).slice(0, 16)}…
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <button
                      onClick={() => {
                        const bId = selectedWinnersBatch.batch_id;
                        const sName = selectedWinnersBatch.scope_name;
                        const bObj = selectedWinnersBatch;
                        setSelectedWinnersBatch(null);
                        handleViewCompletedBatch(bId, sName, {
                          draw_level: bObj.draw_level,
                          completed_at: bObj.completed_at || bObj.created_at,
                          is_latest: Boolean(bObj.is_latest),
                          is_historical: true
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B1F3A] hover:bg-[#1557B0] text-[#F5D77F] text-xs font-bold transition shadow-xs cursor-pointer"
                    >
                      <Trophy className="w-3.5 h-3.5 text-[#C79A3B]" />
                      <span>Open Full Announcement Screen</span>
                    </button>
                    <AdminExcelExportButton
                      onClick={handleExportBatchWinnersExcel}
                      loading={exportingBatchWinnersExcel}
                      disabled={batchWinnersList.length === 0}
                      size="sm"
                      label="Export Excel (with Proof)"
                    />
                  </div>
                </div>
              </div>

              {/* Scrollable Winners List */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2.5">
                {loadingBatchWinners ? (
                  <div className="py-16 text-center space-y-3">
                    <RotateCw className="w-8 h-8 text-[#1a5fb4] animate-spin mx-auto" />
                    <p className="text-xs font-semibold text-[#6b7280]">Loading batch winners from database...</p>
                  </div>
                ) : batchWinnersList.length === 0 ? (
                  <div className="py-16 text-center text-[#6b7280]">
                    <Award className="w-10 h-10 mx-auto mb-2 opacity-40 text-[#0f2040]" />
                    <p className="text-sm font-bold text-[#0f2040]">No Winners Found</p>
                    <p className="text-xs text-[#6b7280] mt-0.5">
                      No winners recorded or announced for this batch yet.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {batchWinnersList.map((w, idx) => (
                      <div
                        key={w.id || idx}
                        className="p-3.5 rounded-xl border border-[#e4e7ee] bg-[#f8f9fc] hover:bg-white transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs min-w-0"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex items-center gap-2 font-bold text-[#0f2040] text-sm flex-wrap min-w-0">
                            <span className="w-6 h-6 rounded-md bg-[#f0f5fe] text-[#1a5fb4] font-mono text-xs flex items-center justify-center font-black shrink-0">
                              {w.reveal_order || idx + 1}
                            </span>
                            <span className="break-words min-w-0">{w.customer_name}</span>
                            {w.customer_mobile && (
                              <span className="font-mono text-xs text-[#6b7280] font-normal break-all">
                                (+91 {w.customer_mobile})
                              </span>
                            )}
                          </div>
                          <div className="text-[#6b7280] text-xs sm:pl-8 flex flex-wrap items-center gap-2 min-w-0">
                            <span className="break-words">Shop: <strong className="text-[#0f2040]">{w.shop_name}</strong></span>
                            <span>•</span>
                            <span className="break-all">Coupon: <strong className="font-mono text-[#0f2040]">{w.coupon_id}</strong></span>
                            <span>•</span>
                            <span className="font-mono font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 break-all">
                              {w.loan_number && String(w.loan_number).trim()
                                ? `Loan No: ${String(w.loan_number).trim()}`
                                : 'Loan No: Not Available'}
                            </span>
                          </div>
                        </div>
                        <span className="px-3 py-1 rounded-lg font-bold bg-[#f0f5fe] text-[#1a5fb4] border border-[#d0e1fd] self-start sm:self-center shrink-0">
                          {w.prize_name}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Pinned Footer */}
              <div className="p-3.5 px-5 border-t border-[#e4e7ee] bg-[#f8f9fc] shrink-0 flex items-center justify-between text-xs">
                <span className="text-[#6b7280]">
                  Total Winners: <strong className="text-[#0f2040]">{batchWinnersList.length}</strong>
                </span>
                <button
                  onClick={() => setSelectedWinnersBatch(null)}
                  className="ld-btn-secondary"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* PREVIOUS DRAWS / WINNERS HISTORY MODAL */}
        {renderPreviousDrawsModal()}

        {/* CONDUCT DRAWS VIEW */}
        {activeMainTab === 'DRAWS' && (
          <>
            {/* Active Batch Recovery Banner (if an in-progress batch is detected) */}
            {activeBatchScope && (
              <div className="bg-amber-500 text-white p-5 rounded-2xl shadow-sm border border-amber-600 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center text-white shrink-0">
                    <RotateCw className="w-6 h-6 animate-spin" />
                  </div>
                  <div>
                    <h4 className="font-bold text-base">
                      Pending Draw Completion: {activeBatchScope.scope_name}
                    </h4>
                    <p className="text-xs text-white/90">
                      A previously started draw is pending completion. Click Complete Draw to safely allocate all
                      remaining prizes in a single transactional operation.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => handleResumeOrCompleteBatch(activeBatchScope.scope_id)}
                  className="px-5 py-2.5 bg-white text-amber-900 font-black rounded-xl shadow-sm text-sm hover:bg-gray-50 transition whitespace-nowrap"
                >
                  Complete Draw &gt;&gt;
                </button>
              </div>
            )}

            {/* Unmapped Retailers Warning Banner */}
            {unmappedCounts.retailers > 0 && (
              <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center text-amber-700 shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-amber-950">
                      Unmapped Retailers Excluded from Draw Eligibility
                    </h4>
                    <p className="text-xs text-amber-800 mt-0.5">
                      <strong>{unmappedCounts.retailers}</strong> paid retailer{unmappedCounts.retailers === 1 ? '' : 's'} with{' '}
                      <strong>{unmappedCounts.coupons.toLocaleString('en-IN')}</strong> assigned coupon{unmappedCounts.coupons === 1 ? '' : 's'} failed the unified hierarchy check (missing {levelLabel('BSM')} assignment or inactive {levelLabel('BSM')} / location mapping).
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleOpenUnmappedModal}
                  className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-sm transition whitespace-nowrap self-start sm:self-auto"
                >
                  Inspect Unmapped Retailers
                </button>
              </div>
            )}

            {/* Error Banner (if scopes failed to load) */}
            {errorMessage && (
              <div className="p-5 bg-red-50 border border-red-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-red-100 flex items-center justify-center text-red-600 shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-red-900">Failed to Load Draw Scopes</h4>
                    <p className="text-xs text-red-700 mt-0.5">{errorMessage}</p>
                  </div>
                </div>
                <button
                  onClick={fetchScopes}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold shadow-sm transition flex items-center gap-1.5 whitespace-nowrap self-start sm:self-auto"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {/* Eligible Draw Locations Section: Clean, Structured Layout */}
            <div className="ld-card p-5 sm:p-6 bg-white border border-[#E2E8F0] rounded-2xl shadow-xs space-y-4">
              {/* Row 1: Section Heading, Context Subtitle & Eligibility Summary Badges */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-[#0B1F3A] flex items-center gap-2">
                    <Trophy className="w-5 h-5 text-[#C79A3B] shrink-0" />
                    <span>
                      {selectedLevel === 'BSM' && selectedLocationId !== null
                        ? `Location #${selectedLocationId} Participants`
                        : 'Eligible Draw Locations'}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selectedLevel === 'BSM' && selectedLocationId !== null
                      ? 'Review individual verified customer coupons and winner eligibility for this branch.'
                      : 'Review location qualification status, coupon thresholds, and draw readiness.'}
                  </p>
                </div>

                {/* Eligibility and Exclusion Information */}
                <div className="flex items-center gap-2.5 flex-wrap">
                  {selectedLocationId === null ? (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span>{filteredScopes.length} Eligible</span>
                    </div>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-[#F0F5FE] text-[#1557B0] border border-[#D0E1FD]">
                      <Users className="w-3.5 h-3.5 text-[#1557B0]" />
                      <span>{filteredLocationParticipants.length} Participants</span>
                    </div>
                  )}

                  {selectedLocationId === null && excludedScopes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setWhyNotEligibleOpen(true)}
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100/80 active:bg-amber-200/60 border border-amber-200/90 px-3 py-1.5 rounded-full transition"
                      title="View list of excluded locations and exact ineligibility reasons"
                    >
                      <HelpCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>Why unavailable?</span>
                      <span className="bg-amber-200/70 text-amber-900 px-1.5 py-0.5 rounded-full text-[10px] font-extrabold">
                        {excludedScopes.length} excluded
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleOpenDataIssuesModal('ALL')}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-red-900 bg-red-50 hover:bg-red-100/80 border border-red-200 px-3 py-1.5 rounded-full transition"
                    title="Inspect excluded loans (junk, missing, or conflicting customer/retailer/branch mappings)"
                  >
                    <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                    <span>Data Issues</span>
                  </button>
                </div>
              </div>

              {/* Subtle Divider */}
              <div className="border-t border-[#F1F5F9]" />

              {/* Row 2: Filter Toolbar (Location Overview, Search Field, Issue Test Coupons) */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 flex-1 flex-wrap sm:flex-nowrap">
                  {/* Location Overview Dropdown */}
                  {selectedLevel === 'BSM' && (
                    <div className="relative w-full sm:w-72">
                      <div className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                        <Building2 className="w-4 h-4" />
                      </div>
                      <select
                        value={selectedLocationId || ''}
                        onChange={(e) => {
                          const val = e.target.value ? Number(e.target.value) : null;
                          setSelectedLocationId(val);
                        }}
                        className="w-full h-10 pl-9 pr-8 border border-[#E2E8F0] hover:border-slate-300 rounded-xl text-xs font-semibold text-[#0B1F3A] bg-white focus:outline-none focus:ring-2 focus:ring-[#1557B0] transition appearance-none cursor-pointer"
                      >
                        <option value="">All Locations Overview ({scopes.length})</option>
                        {scopes.map((s) => (
                          <option key={s.scope_id} value={s.scope_id}>
                            #{s.scope_id} {s.scope_name} ({s.customer_assigned_coupons} coupons){' '}
                            {s.is_completed ? '• Completed' : s.is_eligible ? '• Ready' : '• Under req.'}
                          </option>
                        ))}
                      </select>
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                        <ChevronDown className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  )}

                  {/* Search Field */}
                  <div className="relative w-full sm:flex-1 sm:min-w-[240px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={selectedLocationId !== null ? participantSearchQuery : searchQuery}
                      onChange={(e) => {
                        if (selectedLocationId !== null) {
                          setParticipantSearchQuery(e.target.value);
                        } else {
                          setSearchQuery(e.target.value);
                        }
                      }}
                      placeholder={
                        selectedLocationId !== null
                          ? 'Filter customer, phone, loan...'
                          : `Search ${selectedLevel === 'BSM' ? 'locations' : 'scopes'}...`
                      }
                      className="w-full h-10 pl-10 pr-8 border border-[#E2E8F0] hover:border-slate-300 rounded-xl text-xs text-[#0B1F3A] placeholder:text-slate-400 bg-white focus:outline-none focus:ring-2 focus:ring-[#1557B0] transition"
                    />
                    {(selectedLocationId !== null ? participantSearchQuery : searchQuery) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedLocationId !== null) {
                            setParticipantSearchQuery('');
                          } else {
                            setSearchQuery('');
                          }
                        }}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                        title="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Issue Test Coupons Action */}
                <button
                  type="button"
                  onClick={() => handleOpenIssueTest(selectedLocationId || undefined)}
                  className="h-10 px-4 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 active:scale-[0.98] text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-2 transition whitespace-nowrap shrink-0 self-stretch sm:self-auto"
                  title="Issue test coupons assigned to customers for local sandbox verification"
                >
                  <FlaskConical className="w-4 h-4" />
                  <span>Issue Test Coupons</span>
                </button>
              </div>
            </div>

            {/* LOCATION-SPECIFIC DRILLDOWN VIEW (BSM LEVEL) */}
            {selectedLevel === 'BSM' && selectedLocationId !== null ? (
              <div className="space-y-5">
                {/* Back Button & Breadcrumb */}
                <div className="flex items-center justify-between gap-3">
                  <button
                    onClick={() => setSelectedLocationId(null)}
                    className="text-xs font-bold text-[#1a5fb4] hover:text-[#0f2040] flex items-center gap-1.5 bg-white px-3.5 py-2 rounded-xl border border-[#e4e7ee] shadow-sm transition"
                  >
                    <ArrowRight className="w-4 h-4 rotate-180" />
                    <span>Back to All Locations Overview</span>
                  </button>

                  <div className="flex items-center gap-2 text-xs text-[#6b7280]">
                    <span>{levelLabel('ZSM')}: <strong title={`ID ${selectedZsmId}`}>{selectedZsmLabel}</strong></span>
                    <span>•</span>
                    <span className="font-mono font-bold text-[#0f2040]">Location #{selectedLocationId}</span>
                  </div>
                </div>

                {loadingLocationParticipants ? (
                  <div className="flex items-center justify-center py-20 bg-white rounded-2xl border border-[#e4e7ee]">
                    <div className="flex flex-col items-center gap-3">
                      <div className="w-10 h-10 border-4 border-[#1a5fb4] border-t-transparent rounded-full animate-spin" />
                      <span className="text-sm font-semibold text-[#6b7280]">
                        Loading eligible customers & coupons for Location #{selectedLocationId}...
                      </span>
                    </div>
                  </div>
                ) : locationParticipantsError ? (
                  <div className="p-8 sm:p-12 text-center bg-white rounded-2xl border border-red-200 shadow-sm space-y-4">
                    <div className="w-16 h-16 bg-red-50 rounded-2xl flex items-center justify-center mx-auto text-red-600 border border-red-200">
                      <AlertCircle className="w-8 h-8" />
                    </div>
                    <div className="max-w-md mx-auto">
                      <h4 className="text-lg font-black text-[#0f2040]">Unable to Load Location Customer Data</h4>
                      <p className="text-xs text-red-600 mt-1 leading-relaxed">{locationParticipantsError}</p>
                    </div>
                    <div className="flex items-center justify-center gap-3 pt-2">
                      <button
                        onClick={() => fetchLocationParticipants(selectedLocationId)}
                        className="px-4 py-2.5 bg-[#1a5fb4] hover:bg-[#154e96] text-white rounded-xl text-xs font-bold shadow-md inline-flex items-center gap-2 transition"
                      >
                        <RefreshCw className="w-4 h-4" />
                        <span>Retry Loading Location</span>
                      </button>
                    </div>
                  </div>
                ) : locationDetails ? (
                  <div className="space-y-5">
                    {/* Location Summary Header Card */}
                    <div className="ld-card p-5 sm:p-6 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-mono text-[#6b7280] uppercase tracking-wider">
                              Location #{locationDetails.scope_id}
                            </span>
                            <span className="text-xs text-[#9ca3af]">•</span>
                            <span className="text-xs font-semibold text-[#6b7280]">
                              {levelLabel('BSM')} Location-Wise Draw
                            </span>
                          </div>
                          <h2 className="text-2xl font-black text-[#0f2040] mt-1">
                            {locationDetails.scope_name}
                          </h2>
                          <p className="text-xs text-[#6b7280] mt-0.5">
                            Applicable Rule: <strong className="text-[#1a5fb4]">{locationDetails.condition_name}</strong> ({countNoun(locationDetails.total_gifts, 'configured gift', 'configured gifts')})
                          </p>
                        </div>

                        {/* Status Badges & Quick Actions */}
                        <div className="flex items-center gap-2 flex-wrap">
                          {locationDetails.active_batch ? (
                            <button
                              onClick={() => handleResumeOrCompleteBatch(locationDetails.scope_id)}
                              className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-sm transition"
                            >
                              <RotateCw className="w-3.5 h-3.5 animate-spin" />
                              <span>Resume / Complete Draw &gt;&gt;</span>
                            </button>
                          ) : locationDetails.is_completed && locationDetails.completed_batch ? (
                            <div className="flex items-center gap-2">
                              <span className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Draw Completed</span>
                              </span>
                              <button
                                onClick={() =>
                                  handleViewCompletedBatch(
                                    locationDetails.completed_batch.batch_id,
                                    locationDetails.scope_name
                                  )
                                }
                                className="px-3.5 py-1.5 bg-[#f0f5fe] hover:bg-[#d0e1fd] text-[#1a5fb4] border border-[#d0e1fd] rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>View Winners</span>
                              </button>
                            </div>
                          ) : locationDetails.is_eligible ? (
                            <button
                              onClick={() => handleExecuteDraw(locationDetails.scope_id)}
                              disabled={isStartingBatch}
                              className="px-4 py-2 bg-[#1a5fb4] hover:bg-[#154e96] text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-sm transition hover:scale-[1.01] disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                              {isStartingBatch && executingScopeId === locationDetails.scope_id ? (
                                <>
                                  <RotateCw className="w-3.5 h-3.5 animate-spin text-white" />
                                  <span>Preparing Draw...</span>
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="w-3.5 h-3.5 text-[#c8962e]" />
                                  <span>Execute Draw</span>
                                  <ArrowRight className="w-3.5 h-3.5 text-[#c8962e]" />
                                </>
                              )}
                            </button>
                          ) : null}

                          {locationDetails.requires_issue && (
                            <button
                              onClick={() => handleOpenIssueTest(locationDetails.scope_id)}
                              className="px-3.5 py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm flex items-center gap-1.5 transition"
                            >
                              <FlaskConical className="w-3.5 h-3.5" />
                              <span>Issue Required Coupons</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 4 Stat Metrics Pills */}
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2 border-t border-[#e4e7ee]">
                        <div className="p-3 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee]">
                          <span className="text-[10px] font-bold text-[#6b7280] uppercase tracking-wider block">
                            Assigned Customer Coupons
                          </span>
                          <div className="text-xl font-black text-[#0f2040] font-mono mt-1">
                            {locationDetails.customer_assigned_coupons.toLocaleString()}
                            <span className="text-xs font-normal text-[#6b7280] ml-1">
                              / {locationDetails.min_coupons_required || 250} min
                            </span>
                          </div>
                        </div>

                        <div className="p-3 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee]">
                          <span className="text-[10px] font-bold text-[#6b7280] uppercase tracking-wider block">
                            Eligible Unique Customers
                          </span>
                          <div className="text-xl font-black text-emerald-700 font-mono mt-1">
                            {locationDetails.eligible_unique_customers.toLocaleString()}
                          </div>
                        </div>

                        <div className="p-3 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee]">
                          <span className="text-[10px] font-bold text-[#6b7280] uppercase tracking-wider block">
                            Retailer Inventory
                          </span>
                          <div className="text-xl font-black text-[#1a5fb4] font-mono mt-1">
                            {(locationDetails.total_retailer_coupons || 0).toLocaleString()}
                          </div>
                        </div>

                        <div className="p-3 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee]">
                          <span className="text-[10px] font-bold text-[#6b7280] uppercase tracking-wider block">
                            Prize Allocation
                          </span>
                          <div className="text-xl font-black text-[#c8962e] font-mono mt-1">
                            {countNoun(locationDetails.total_gifts, 'Gift', 'Gifts')}
                          </div>
                        </div>
                      </div>

                      {/* Exclusion or Warning Reason */}
                      {locationDetails.lock_reason && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <div>
                            <strong>Status: {locationDetails.lock_reason}</strong>
                            <div className="text-[11px] text-amber-800 mt-0.5">
                              {locationDetails.exclusion_reason ||
                                `Requires at least ${locationDetails.min_coupons_required || 250} customer-assigned coupons to unlock draw eligibility.`}
                            </div>
                          </div>
                        </div>
                      )}

                      {Number(locationDetails.excluded_no_loan_number_count || 0) > 0 && (
                        <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <div>
                            <strong>
                              {locationDetails.excluded_no_loan_number_count} customer(s) excluded due to missing loan number
                            </strong>
                            <div className="text-[11px] text-amber-800 mt-0.5">
                              Customers without a verified loan number cannot enter lucky draws until their loan number is updated.
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Participants List Table Card */}
                    <div className="ld-card overflow-hidden">
                      <div className="p-4 sm:p-5 border-b border-[#e4e7ee] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <h4 className="text-base font-bold text-[#0f2040] flex items-center gap-2">
                            <Users className="w-4 h-4 text-[#1a5fb4]" />
                            <span>Eligible Customers & Assigned Coupons</span>
                          </h4>
                          <p className="text-xs text-[#6b7280] mt-0.5">
                            Showing customer records and coupon badges eligible for this location's draw.
                          </p>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          {locationDetails.total_tickets !== undefined && (
                            <span className="px-3 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold shrink-0">
                              Total Tickets: {Number(locationDetails.total_tickets || 0).toLocaleString()}
                            </span>
                          )}
                          <span className="px-3 py-1 bg-[#f0f5fe] text-[#1a5fb4] border border-[#d0e1fd] rounded-xl text-xs font-bold shrink-0 self-start sm:self-center">
                            {filteredLocationParticipants.length} of {locationParticipants.length} Customers
                          </span>
                          <AdminExcelExportButton
                            onClick={handleExportParticipantsExcel}
                            loading={exportingParticipantsExcel}
                            disabled={locationParticipants.length === 0}
                            size="sm"
                          />
                        </div>
                      </div>

                      {locationParticipants.length === 0 ? (
                        <div className="p-8 sm:p-12 text-center space-y-4">
                          <div className="w-14 h-14 bg-amber-50 rounded-2xl flex items-center justify-center mx-auto text-amber-600 border border-amber-200">
                            <Ticket className="w-7 h-7" />
                          </div>
                          <div className="max-w-md mx-auto">
                            <h5 className="text-base font-bold text-[#0f2040]">
                              {locationDetails.is_completed
                                ? 'All Coupons Entered in Completed Draw'
                                : 'No Customer-Assigned Coupons Found'}
                            </h5>
                            <p className="text-xs text-[#6b7280] mt-1 leading-relaxed">
                              {locationDetails.is_completed
                                ? `All eligible coupons for ${locationDetails.scope_name} participated in completed batch ${locationDetails.completed_batch?.batch_id}.`
                                : `This location currently has ${locationDetails.customer_assigned_coupons} assigned coupons. A minimum of ${locationDetails.min_coupons_required || 250} coupons assigned to customers is required to unlock this draw.`}
                            </p>
                          </div>

                          <div className="flex items-center justify-center gap-3 pt-1">
                            {locationDetails.is_completed && locationDetails.completed_batch ? (
                              <button
                                onClick={() =>
                                  handleViewCompletedBatch(
                                    locationDetails.completed_batch.batch_id,
                                    locationDetails.scope_name
                                  )
                                }
                                className="ld-btn-secondary"
                              >
                                <Eye className="w-4 h-4 text-[#1a5fb4]" />
                                <span>View Completed Winners</span>
                              </button>
                            ) : locationDetails.requires_issue ? (
                              <button
                                onClick={() => handleOpenIssueTest(locationDetails.scope_id)}
                                className="px-4 py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold shadow-md flex items-center gap-2 transition hover:scale-[1.02]"
                              >
                                <FlaskConical className="w-4 h-4" />
                                <span>Issue Test Coupons for {locationDetails.scope_name}</span>
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : filteredLocationParticipants.length === 0 ? (
                        <div className="p-8 text-center space-y-3">
                          <Search className="w-8 h-8 text-[#9ca3af] mx-auto opacity-50" />
                          <p className="text-xs font-semibold text-[#6b7280]">
                            No customers match '{participantSearchQuery}'.
                          </p>
                          <button
                            onClick={() => setParticipantSearchQuery('')}
                            className="ld-btn-secondary text-xs"
                          >
                            Clear Filter
                          </button>
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="ld-table text-xs">
                            <thead>
                              <tr>
                                <th className="text-left py-3 px-4">#</th>
                                <th className="text-left py-3 px-4">Customer Name</th>
                                <th className="text-left py-3 px-4">Mobile</th>
                                <th className="text-center py-3 px-4">Loan Number</th>
                                <th className="text-left py-3 px-4">Retailer / Shop</th>
                                <th className="text-left py-3 px-4">Assigned Coupon IDs</th>
                                <th className="text-right py-3 px-4">Coupons</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#f1f3f8]">
                              {filteredLocationParticipants.map((p, idx) => (
                                <tr key={p.customer_id || idx} className="hover:bg-[#f8f9fc] transition">
                                  <td className="py-3 px-4 font-mono text-[#6b7280]">{idx + 1}</td>
                                  <td className="py-3 px-4 font-bold text-[#0f2040]">
                                    {p.customer_name}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-[#6b7280]">
                                    {p.customer_mobile || p.masked_mobile || '—'}
                                  </td>
                                  <td className="py-3 px-4 text-center">
                                    <span className="font-mono font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px]">
                                      {p.loan_number && String(p.loan_number).trim()
                                        ? String(p.loan_number).trim()
                                        : 'N/A'}
                                    </span>
                                  </td>
                                  <td className="py-3 px-4 text-[#4b5563] truncate max-w-[180px]" title={p.shop_name}>
                                    {p.shop_name}
                                  </td>
                                  <td className="py-3 px-4">
                                    <div className="flex flex-wrap gap-1 max-w-sm">
                                      {p.coupon_codes.slice(0, 4).map((c, cIdx) => (
                                        <span
                                          key={cIdx}
                                          className="font-mono text-[11px] font-bold px-2 py-0.5 bg-[#f0f5fe] text-[#1a5fb4] rounded border border-[#d0e1fd]"
                                        >
                                          {c}
                                        </span>
                                      ))}
                                      {p.coupon_codes.length > 4 && (
                                        <span className="text-[11px] text-[#6b7280] font-semibold self-center">
                                          +{p.coupon_codes.length - 4} more
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-3 px-4 text-right">
                                    <span className="font-mono font-bold text-xs bg-[#f1f3f8] px-2 py-1 rounded text-[#0f2040] whitespace-nowrap">
                                      Coupons (ref): {p.coupon_count ?? p.coupons_count}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              /* ALL SCOPES OVERVIEW GRID */
              <>
                {loading ? (
                  <div className="flex items-center justify-center py-20 bg-white rounded-2xl border border-[#e4e7ee]">
                    <div className="flex flex-col items-center gap-3">
                      <div className="w-10 h-10 border-4 border-[#1a5fb4] border-t-transparent rounded-full animate-spin" />
                      <span className="text-sm font-semibold text-[#6b7280]">
                        Loading authoritative {levelLabel(selectedLevel)} scopes & coupon metrics...
                      </span>
                    </div>
                  </div>
                ) : filteredScopes.length === 0 ? (
                  <div className="p-8 sm:p-12 text-center bg-white rounded-2xl border border-[#e4e7ee] shadow-sm space-y-4">
                    <div className="w-16 h-16 bg-amber-50 rounded-2xl flex items-center justify-center mx-auto text-amber-600 border border-amber-200">
                      <AlertCircle className="w-8 h-8" />
                    </div>
                    <div className="max-w-md mx-auto">
                      <h4 className="text-lg font-black text-[#0f2040]">
                        {searchQuery !== ''
                          ? 'No Matching Locations'
                          : scopes.length > 0 && scopes.every((s) => s.is_completed)
                            ? 'All Location Draws Completed'
                            : 'No Locations Currently Eligible'}
                      </h4>
                      <p className="text-xs text-[#6b7280] mt-1.5 leading-relaxed">
                        {searchQuery !== ''
                          ? `No locations match your search query "${searchQuery}".`
                          : scopes.length > 0 && scopes.every((s) => s.is_completed)
                            ? `All locations for ${levelLabel(selectedLevel)} level under this ${levelLabel('ZSM')} have successfully completed their official draws.`
                            : selectedLevel === 'BSM'
                              ? 'Locations require at least 250 customer-assigned coupons to unlock draw eligibility and must not have already completed that draw.'
                              : `No scopes currently meet the required customer coupon threshold or all draws for ${levelLabel(selectedLevel)} level have been completed.`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                      {searchQuery !== '' ? (
                        <button onClick={() => setSearchQuery('')} className="ld-btn-secondary">
                          Clear Search
                        </button>
                      ) : scopes.length > 0 && scopes.every((s) => s.is_completed) ? (
                        <button onClick={() => setActiveMainTab('HISTORY')} className="ld-btn-secondary">
                          <History className="w-4 h-4 text-[#1a5fb4]" />
                          <span>View Draw History</span>
                        </button>
                      ) : (
                        <>
                          {excludedScopes.length > 0 && (
                            <button
                              onClick={() => setWhyNotEligibleOpen(true)}
                              className="ld-btn-secondary"
                            >
                              <HelpCircle className="w-4 h-4 text-amber-600" />
                              <span>Why unavailable? ({excludedScopes.length} Excluded)</span>
                            </button>
                          )}
                          {excludedScopes.some(
                            (s) =>
                              !s.is_completed &&
                              s.customer_assigned_coupons < (s.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1))
                          ) && (
                              <button
                                onClick={() => handleOpenIssueTest()}
                                className="px-4 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold shadow-md flex items-center gap-2 transition hover:scale-[1.02]"
                              >
                                <FlaskConical className="w-4 h-4" />
                                <span>Issue Test Coupons (Sandbox)</span>
                              </button>
                            )}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {filteredScopes.map((scope) => {
                      const isLocked = scope.is_locked;
                      const hasActiveBatch = Boolean(scope.active_batch);

                      return (
                        <div
                          key={scope.scope_id}
                          className={`ld-card overflow-hidden flex flex-col justify-between ${hasActiveBatch
                            ? 'border-amber-400 ring-2 ring-amber-400/20'
                            : isLocked
                              ? 'border-red-200 bg-red-50/10'
                              : 'hover:border-[#cdd2dd] hover:shadow-md'
                            }`}
                        >
                          {/* Scope Header */}
                          <div className="p-5 pb-3 border-b border-[#e4e7ee]">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="text-[11px] font-mono text-[#6b7280] uppercase tracking-wider" title={`ID ${scope.scope_id}`}>
                                  {selectedLevel === 'BSM' ? `Location #${scope.scope_id}` : selectedLevel === 'ZSM' ? levelLabel('ZSM') : `ID: ${scope.scope_id}`}
                                </span>
                                <h3 className="text-lg font-bold text-[#0f2040] mt-0.5 leading-snug">
                                  {scope.scope_name}
                                </h3>
                                <button
                                  onClick={() => handleOpenPrizes(scope.scope_id)}
                                  className="text-xs text-[#1a5fb4] hover:text-[#0f2040] font-bold inline-flex items-center gap-1 mt-1 transition"
                                  title="View applicable gifts for this scope"
                                >
                                  <Gift className="w-3.5 h-3.5 text-[#c8962e]" />
                                  <span>View Gifts</span>
                                </button>
                              </div>

                              {/* Status Badge */}
                              {hasActiveBatch ? (
                                <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-100 text-amber-800 border border-amber-200 flex items-center gap-1">
                                  <RotateCw className="w-3 h-3 animate-spin" /> In Progress
                                </span>
                              ) : isLocked ? (
                                <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-red-50 text-red-700 border border-red-200 flex items-center gap-1">
                                  <Lock className="w-3 h-3" /> Locked
                                </span>
                              ) : (
                                <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                                  <Check className="w-3 h-3" /> Eligible
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Essential Draw Info & Condition */}
                          <div className="p-4 sm:p-5 space-y-3">
                            <div className="space-y-2 text-xs">
                              <div className="flex items-center justify-between text-[#0f2040]">
                                <span className="text-[#6b7280]">Applicable Rule:</span>
                                <span className="font-bold text-[#1a5fb4] truncate max-w-[200px]" title={scope.condition_name}>
                                  {scope.condition_name}
                                </span>
                              </div>

                              <div className="flex items-center justify-between text-[#0f2040]">
                                <span className="text-[#6b7280]">Customer Coupons:</span>
                                <span className="font-bold text-[#0f2040] font-mono">
                                  {scope.customer_assigned_coupons.toLocaleString()} / {scope.min_coupons_required || 250} min
                                </span>
                              </div>

                              <div className="flex items-center justify-between text-[#0f2040]">
                                <span className="text-[#6b7280]">Gift Allocation:</span>
                                <span className="font-bold text-[#0f2040] bg-[#f1f3f8] px-2 py-0.5 rounded-md">
                                  {scope.total_gifts} {scope.total_gifts === 1 ? 'Gift' : 'Gifts'}
                                </span>
                              </div>
                            </div>

                            {/* Lock Warning Message */}
                            {isLocked && scope.lock_reason && (
                              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                                <div>
                                  <strong>{scope.lock_reason}</strong>
                                  <div className="text-[11px] text-red-600 mt-0.5">
                                    Current: {scope.customer_assigned_coupons.toLocaleString()} customer coupons.
                                  </div>
                                </div>
                              </div>
                            )}

                            {Number(scope.excluded_no_loan_number_count || 0) > 0 && (
                              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 flex items-start gap-2">
                                <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                                <span>
                                  <strong>{scope.excluded_no_loan_number_count}</strong> customer(s) excluded (missing loan number).
                                </span>
                              </div>
                            )}
                          </div>

                          {/* Action Footer */}
                          <div className="p-5 pt-0 space-y-2">
                            {selectedLevel === 'BSM' && (
                              <button
                                onClick={() => setSelectedLocationId(scope.scope_id)}
                                className="w-full py-2 bg-[#f0f5fe] hover:bg-[#d0e1fd] text-[#1a5fb4] font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition"
                                title="View eligible customer list and coupons for this location"
                              >
                                <Users className="w-3.5 h-3.5" />
                                <span>View Customer Coupons ({scope.customer_assigned_coupons})</span>
                              </button>
                            )}

                            {hasActiveBatch ? (
                              <button
                                onClick={() => handleResumeOrCompleteBatch(scope.scope_id)}
                                className="w-full py-3 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl shadow-sm text-sm flex items-center justify-center gap-2 transition"
                              >
                                <RotateCw className="w-4 h-4 animate-spin" />
                                <span>Complete Draw &gt;&gt;</span>
                              </button>
                            ) : isLocked ? (
                              <button
                                disabled
                                className="w-full py-3 bg-[#f1f3f8] text-[#9ca3af] font-bold rounded-xl text-sm flex items-center justify-center gap-2 cursor-not-allowed border border-[#e4e7ee]"
                              >
                                <Lock className="w-4 h-4 text-[#9ca3af]" />
                                <span>Draw Locked</span>
                              </button>
                            ) : (
                              <button
                                onClick={() => handleExecuteDraw(scope.scope_id)}
                                disabled={isStartingBatch}
                                className="w-full py-3 bg-[#1a5fb4] hover:bg-[#154e96] text-white font-bold rounded-xl shadow-sm text-sm flex items-center justify-center gap-2 transition hover:scale-[1.01] disabled:opacity-60 disabled:cursor-not-allowed"
                              >
                                {isStartingBatch && executingScopeId === scope.scope_id ? (
                                  <>
                                    <RotateCw className="w-4 h-4 animate-spin text-white" />
                                    <span>Preparing Draw...</span>
                                  </>
                                ) : (
                                  <>
                                    <PlayCircle className="w-4 h-4 text-[#c8962e]" />
                                    <span>Execute Draw</span>
                                    <ArrowRight className="w-4 h-4 text-[#c8962e]" />
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </>
        )}


        {/* VIEW GIFTS / PRIZE CATALOG MODAL */}
        {prizesModalOpen && (
          <div
            className="ld-modal-overlay"
            onClick={() => setPrizesModalOpen(false)}
          >
            <div
              className="ld-modal-dialog max-w-5xl w-full max-h-[88vh] bg-white rounded-2xl shadow-2xl border border-[#e4e7ee] flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Pinned Header */}
              <div className="p-4 sm:p-5 border-b border-[#e4e7ee] bg-white shrink-0 relative">
                {/* Close Button */}
                <button
                  onClick={() => setPrizesModalOpen(false)}
                  className="absolute right-4 top-4 p-2 rounded-xl text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
                  title="Close (Esc)"
                >
                  <X className="w-5 h-5" />
                </button>

                <div className="pr-10">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="px-2.5 py-0.5 text-[11px] font-bold rounded-md bg-[#f0f5fe] text-[#1a5fb4] border border-[#d0e1fd] uppercase tracking-wider">
                      {selectedLevel === 'BSM'
                        ? `${levelLabel('BSM')} · Location-wise Draw`
                        : `${levelLabel(selectedLevel)} Draw`}
                    </span>
                    <span className="text-xs text-[#6b7280] font-mono">
                      <span title={`ID ${selectedZsmId}`}>{selectedZsmLabel}</span>
                    </span>
                  </div>

                  <h3 className="text-xl sm:text-2xl font-black text-[#0f2040]">
                    {selectedLevel === 'BSM'
                      ? `${levelLabel('BSM')} Prize Catalog`
                      : selectedLevel === 'ASM'
                        ? `${levelLabel('ASM')} Draw Prize — Honda Activa`
                        : selectedLevel === 'RSM'
                          ? `${levelLabel('RSM')} Draw Prize — Alto Car`
                          : `${levelLabel('ZSM')} Draw — 117 Grand Prizes`}
                  </h3>
                  <p className="text-xs text-[#6b7280] mt-0.5">
                    {selectedLevel === 'BSM'
                      ? 'Select a coupon threshold condition below to view the exact prizes and quantities distributed for that tier.'
                      : selectedLevel === 'ASM'
                        ? `Official prize specification and real-time inventory for the ${levelLabel('ASM')} Draw.`
                        : selectedLevel === 'RSM'
                          ? `Official prize specification and real-time inventory for the ${levelLabel('RSM')} Draw.`
                          : 'Complete catalog of all 117 grand prizes grouped by prize tier.'}
                  </p>
                </div>

                {/* BSM 5-Condition Threshold Selector */}
                {selectedLevel === 'BSM' && Array.isArray(prizesData?.all_rules) && prizesData.all_rules.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-[#f1f3f8] space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[#0f2040]">Select Coupon Threshold Condition:</span>
                      <span className="text-[#6b7280]">
                        Condition {bsmSelectedConditionIndex + 1} of {prizesData.all_rules.length}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                      {prizesData.all_rules.map((rule: any, idx: number) => {
                        const isSelected = bsmSelectedConditionIndex === idx;
                        const label = rule.max_coupons
                          ? `${Number(rule.min_coupons).toLocaleString()} - ${Number(rule.max_coupons).toLocaleString()} Coupons`
                          : `${Number(rule.min_coupons).toLocaleString()}+ Coupons`;
                        return (
                          <button
                            key={rule.rule_id || idx}
                            type="button"
                            onClick={() => setBsmSelectedConditionIndex(idx)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${isSelected
                              ? 'bg-[#1a5fb4] text-white shadow-sm ring-2 ring-[#1a5fb4]/20'
                              : 'bg-[#f1f3f8] hover:bg-[#e4e7ee] text-[#0f2040]'
                              }`}
                          >
                            <span>Condition {idx + 1}: {label}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${isSelected ? 'bg-white/20 text-white' : 'bg-[#e4e7ee] text-[#6b7280]'
                                }`}
                            >
                              {countNoun(rule.total_gifts || rule.prizes?.length || 0, 'Gift', 'Gifts')}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Scrollable Prize Content Area */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                {prizesLoading ? (
                  <div className="py-20 text-center space-y-3">
                    <RotateCw className="w-8 h-8 text-[#1a5fb4] animate-spin mx-auto" />
                    <p className="text-xs font-semibold text-[#6b7280]">
                      Loading prize catalog from database...
                    </p>
                  </div>
                ) : prizesError ? (
                  <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span>{prizesError}</span>
                  </div>
                ) : (() => {
                  const bsmRules = prizesData?.all_rules || prizesData?.all_tier_rules;
                  const hasBsmRules = Array.isArray(bsmRules) && bsmRules.length > 0;
                  const currentBsmRule = hasBsmRules
                    ? bsmRules[Math.min(bsmSelectedConditionIndex, bsmRules.length - 1)]
                    : null;
                  const displayPrizes = selectedLevel === 'BSM' && hasBsmRules
                    ? (currentBsmRule?.prizes || [])
                    : (prizesData?.prizes || []);

                  if (!displayPrizes || displayPrizes.length === 0) {
                    return (
                      <div className="py-16 text-center text-[#6b7280]">
                        <Gift className="w-10 h-10 mx-auto mb-2 opacity-40 text-[#0f2040]" />
                        <p className="text-sm font-bold text-[#0f2040]">No Prizes Found</p>
                        <p className="text-xs text-[#6b7280] mt-0.5">
                          No prize breakdown configured for this condition.
                        </p>
                      </div>
                    );
                  }

                  const renderPrizeCard = (prize: any, idx: number) => {
                    const prizeId = prize.prize_id || prize.id || idx + 1;
                    const hasImage = Boolean(prize.image_url);

                    return (
                      <div
                        key={`${prizeId}-${idx}`}
                        className="p-3 rounded-xl border border-[#e4e7ee] bg-white hover:border-[#cdd2dd] hover:shadow-sm transition flex flex-col justify-between"
                      >
                        {/* Image Box */}
                        <div className="w-full h-28 rounded-lg bg-[#f8f9fc] border border-[#f1f3f8] flex items-center justify-center p-2 mb-2.5 overflow-hidden">
                          {hasImage ? (
                            <img
                              src={prize.image_url}
                              alt={prize.name}
                              className="w-full h-full object-contain"
                              onError={(e) => {
                                (e.target as HTMLElement).style.display = 'none';
                                const parent = (e.target as HTMLElement).parentElement;
                                if (parent) {
                                  const fallback = document.createElement('div');
                                  fallback.className = 'w-full h-full flex items-center justify-center text-[#c8962e] opacity-60';
                                  fallback.innerHTML = '<svg class="w-8 h-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>';
                                  parent.appendChild(fallback);
                                }
                              }}
                            />
                          ) : (
                            <Gift className="w-8 h-8 text-[#c8962e] opacity-60" />
                          )}
                        </div>

                        {/* Prize Details */}
                        <div className="space-y-1.5 flex-1 flex flex-col justify-between">
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap mb-1">
                              {prize.reveal_order && (
                                <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold bg-[#f0f5fe] text-[#1a5fb4] border border-[#d0e1fd] rounded">
                                  Reveal #{prize.reveal_order}
                                </span>
                              )}
                              {prize.tier && (
                                <span className="px-1.5 py-0.5 text-[10px] font-medium bg-[#f1f3f8] text-[#4b5563] rounded">
                                  Tier {prize.tier}
                                </span>
                              )}
                            </div>

                            <h4
                              className="text-xs sm:text-sm font-bold text-[#0f2040] leading-snug line-clamp-2"
                              title={prize.name}
                            >
                              {prize.name}
                            </h4>
                          </div>

                          {/* Quantity and Inventory info */}
                          <div className="pt-2 border-t border-[#f1f3f8] flex items-center justify-between text-xs">
                            <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100">
                              Qty: {prize.quantity} to distribute
                            </span>

                            {(prize.remaining_quantity !== undefined || prize.available_quantity !== undefined) && (
                              <span className="text-[11px] text-[#6b7280] font-mono" title="Available catalog stock">
                                {prize.remaining_quantity ?? prize.available_quantity} in stock
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  };

                  if (selectedLevel === 'ZSM') {
                    const tier1Prizes = displayPrizes.filter((p: any) => (p.tier || 3) === 1);
                    const tier2Prizes = displayPrizes.filter((p: any) => (p.tier || 3) === 2);
                    const tier3Prizes = displayPrizes.filter((p: any) => (p.tier || 3) === 3 || !p.tier);

                    const tierGroups = [
                      { tier: 1, label: 'Tier 1 — Grand Prizes', bg: 'bg-amber-50', text: 'text-amber-900', border: 'border-amber-200', prizes: tier1Prizes },
                      { tier: 2, label: 'Tier 2 — Super Prizes', bg: 'bg-blue-50', text: 'text-blue-900', border: 'border-blue-200', prizes: tier2Prizes },
                      { tier: 3, label: 'Tier 3 — Consolation & Home Appliances', bg: 'bg-purple-50', text: 'text-purple-900', border: 'border-purple-200', prizes: tier3Prizes }
                    ];

                    return (
                      <div className="space-y-6">
                        {tierGroups.map((tg) => {
                          if (tg.prizes.length === 0) return null;
                          const tierTotal = tg.prizes.reduce((s: number, p: any) => s + (p.quantity || 1), 0);

                          return (
                            <div key={tg.tier} className="space-y-3">
                              <div className="flex items-center justify-between border-b border-[#e4e7ee] pb-2">
                                <div className="flex items-center gap-2">
                                  <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${tg.bg} ${tg.text} ${tg.border}`}>
                                    {tg.label}
                                  </span>
                                  <span className="text-xs text-[#6b7280]">
                                    ({tg.prizes.length} unique items)
                                  </span>
                                </div>
                                <span className="text-xs font-bold text-[#0f2040]">
                                  {tierTotal} {tierTotal === 1 ? 'Prize' : 'Prizes'}
                                </span>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                                {tg.prizes.map((p: any, idx: number) => renderPrizeCard(p, idx))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  }

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                      {displayPrizes.map((prize: any, idx: number) => renderPrizeCard(prize, idx))}
                    </div>
                  );
                })()}
              </div>

              {/* Pinned Footer */}
              <div className="p-3.5 sm:p-4 px-5 sm:px-6 border-t border-[#e4e7ee] bg-[#f8f9fc] shrink-0 flex items-center justify-between">
                <div className="text-xs text-[#6b7280]">
                  {(() => {
                    const bsmRules = prizesData?.all_rules || prizesData?.all_tier_rules;
                    const hasBsmRules = Array.isArray(bsmRules) && bsmRules.length > 0;
                    const currentBsmRule = hasBsmRules
                      ? bsmRules[Math.min(bsmSelectedConditionIndex, bsmRules.length - 1)]
                      : null;
                    const displayPrizes = selectedLevel === 'BSM' && hasBsmRules
                      ? (currentBsmRule?.prizes || [])
                      : (prizesData?.prizes || []);
                    const totalCount = selectedLevel === 'BSM' && hasBsmRules
                      ? (currentBsmRule?.total_gifts || displayPrizes.reduce((sum: number, p: any) => sum + (p.quantity || 1), 0))
                      : (prizesData?.total_gifts || displayPrizes.reduce((sum: number, p: any) => sum + (p.quantity || 1), 0));

                    return (
                      <span>
                        Total to distribute: <strong className="text-[#0f2040]">{totalCount}</strong> {totalCount === 1 ? 'prize' : 'prizes'}
                        {displayPrizes.length > 0 && ` (${displayPrizes.length} unique items)`}
                      </span>
                    );
                  })()}
                </div>
                <button
                  onClick={() => setPrizesModalOpen(false)}
                  className="ld-btn-secondary"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* REVERT DRAW CONFIRMATION MODAL */}
        {renderRevertModal()}

        {/* WHY NOT ELIGIBLE MODAL */}
        {whyNotEligibleOpen && (
          <div
            className="ld-modal-overlay"
            onClick={() => setWhyNotEligibleOpen(false)}
          >
            <div
              className="ld-modal-dialog max-w-3xl w-full p-6 sm:p-8 space-y-6 flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="flex items-start justify-between gap-4 border-b border-[#e4e7ee] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1">
                      <HelpCircle className="w-3.5 h-3.5 text-amber-600" />
                      Ineligibility Audit
                    </span>
                    <span className="text-xs text-[#6b7280] font-mono">
                      {levelLabel(selectedLevel)} Level · {selectedZsmId ? selectedZsmLabel : ''}
                    </span>
                  </div>
                  <h3 className="text-xl sm:text-2xl font-black text-[#0f2040] mt-1.5">
                    Why Are Locations Not Eligible?
                  </h3>
                  <p className="text-xs text-[#6b7280] mt-0.5">
                    Authoritative backend explanation for every excluded location based on genuine customer coupons and draw completion status.
                  </p>
                </div>

                <button
                  onClick={() => setWhyNotEligibleOpen(false)}
                  className="p-2 rounded-full text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Filter Chips & Search Bar */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
                  {[
                    { id: 'ALL', label: `All Excluded (${excludedScopes.length})` },
                    {
                      id: 'BELOW_THRESHOLD',
                      label: `Below Threshold (${excludedScopes.filter(s => !s.is_completed && s.customer_assigned_coupons < (s.min_coupons_required || 250)).length})`
                    },
                    {
                      id: 'COMPLETED',
                      label: `Draw Completed (${excludedScopes.filter(s => s.is_completed).length})`
                    },
                    {
                      id: 'OTHER',
                      label: `Other (${excludedScopes.filter(s => !s.is_completed && s.customer_assigned_coupons >= (s.min_coupons_required || 250)).length})`
                    }
                  ].map((chip) => (
                    <button
                      key={chip.id}
                      onClick={() => setWhyNotFilter(chip.id as any)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${whyNotFilter === chip.id
                        ? 'bg-[#0f2040] text-white shadow-sm'
                        : 'bg-[#f1f3f8] hover:bg-[#e4e7ee] text-[#0f2040]'
                        }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-56">
                  <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={whyNotSearch}
                    onChange={(e) => setWhyNotSearch(e.target.value)}
                    placeholder="Filter locations..."
                    className="w-full pl-8 pr-3 py-1.5 border border-[#e4e7ee] rounded-xl text-xs text-[#0f2040] focus:outline-none focus:ring-2 focus:ring-[#1a5fb4]"
                  />
                </div>
              </div>

              {/* Excluded Scopes List */}
              <div className="overflow-y-auto space-y-3 pr-1 flex-1 min-h-[220px]">
                {(() => {
                  const filtered = excludedScopes.filter((s) => {
                    const matchSearch =
                      !whyNotSearch || s.scope_name.toLowerCase().includes(whyNotSearch.toLowerCase());
                    if (!matchSearch) return false;

                    const minReq = s.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
                    if (whyNotFilter === 'BELOW_THRESHOLD') return !s.is_completed && s.customer_assigned_coupons < minReq;
                    if (whyNotFilter === 'COMPLETED') return s.is_completed;
                    if (whyNotFilter === 'OTHER') return !s.is_completed && s.customer_assigned_coupons >= minReq;
                    return true;
                  });

                  if (filtered.length === 0) {
                    return (
                      <div className="py-12 text-center text-[#6b7280]">
                        <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-500 opacity-60" />
                        <p className="text-xs font-bold text-[#0f2040]">No excluded locations match this filter</p>
                      </div>
                    );
                  }

                  return filtered.map((scope) => {
                    const minReq = scope.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
                    const currCoupons = scope.customer_assigned_coupons || 0;
                    const percent = Math.min(100, Math.round((currCoupons / minReq) * 100));

                    return (
                      <div
                        key={scope.scope_id}
                        className="p-4 rounded-xl border border-[#e4e7ee] bg-[#f8f9fc]/70 hover:bg-white hover:border-[#cdd2dd] transition space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              {selectedLevel !== 'ZSM' && (
                                <span className="text-[11px] font-mono font-bold text-[#6b7280]">
                                  #{scope.scope_id}
                                </span>
                              )}
                              <h4 className="text-base font-bold text-[#0f2040]">
                                {scope.scope_name}
                              </h4>
                            </div>
                            <div className="text-xs text-red-700 font-semibold mt-1 flex items-center gap-1.5">
                              <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                              <span>{scope.exclusion_reason || scope.lock_reason || 'Ineligible for draw'}</span>
                            </div>
                          </div>

                          {/* Status Tag */}
                          <div>
                            {scope.is_completed ? (
                              <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1 whitespace-nowrap">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Draw Completed
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1 whitespace-nowrap">
                                <Lock className="w-3.5 h-3.5 text-amber-600" /> Below Threshold
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Coupon Progress Metric */}
                        {!scope.is_completed && (
                          <div className="space-y-1 bg-white p-3 rounded-xl border border-[#e4e7ee]">
                            <div className="flex justify-between text-xs">
                              <span className="text-[#6b7280] font-semibold">Customer-Assigned Coupons:</span>
                              <span className="font-bold text-[#0f2040]">
                                {currCoupons} / {minReq} Required ({percent}%)
                              </span>
                            </div>
                            <div className="w-full bg-[#f1f3f8] rounded-full h-2 overflow-hidden">
                              <div
                                className="h-full bg-gradient-to-r from-amber-500 to-[#1a5fb4] rounded-full transition-all"
                                style={{ width: `${percent}%` }}
                              />
                            </div>
                            <div className="text-[11px] text-[#6b7280] text-right">
                              {minReq - currCoupons > 0
                                ? `${minReq - currCoupons} more coupons needed to unlock draw`
                                : 'Threshold reached'}
                            </div>
                          </div>
                        )}

                        {/* Action Shortcuts */}
                        <div className="flex items-center justify-end gap-2 pt-1">
                          {!scope.is_completed && (
                            <button
                              onClick={() => {
                                setWhyNotEligibleOpen(false);
                                handleOpenIssueTest(scope.scope_id);
                              }}
                              className="px-3 py-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm flex items-center gap-1.5 transition"
                            >
                              <FlaskConical className="w-3.5 h-3.5" />
                              <span>Issue Test Coupons</span>
                            </button>
                          )}

                          {scope.is_completed && scope.completed_batch && (
                            <>
                              <button
                                onClick={() => {
                                  setWhyNotEligibleOpen(false);
                                  handleViewCompletedBatch(
                                    scope.completed_batch.batch_id,
                                    scope.scope_name
                                  );
                                }}
                                className="px-3 py-1.5 bg-[#f0f5fe] hover:bg-[#d0e1fd] text-[#1a5fb4] border border-[#d0e1fd] rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
                                title="View completed draw winners"
                              >
                                <Eye className="w-3.5 h-3.5 text-[#1a5fb4]" />
                                <span>View Results</span>
                              </button>
                              <button
                                onClick={() => {
                                  setWhyNotEligibleOpen(false);
                                  handleOpenRevert(scope.completed_batch);
                                }}
                                className="ld-btn-danger"
                                title="Safely revert this completed draw"
                              >
                                <RotateCcw className="w-3.5 h-3.5 text-red-600" />
                                <span>Revert Draw</span>
                              </button>
                            </>
                          )}

                          <button
                            onClick={() => handleOpenPrizes(scope.scope_id)}
                            className="px-3 py-1.5 bg-white hover:bg-[#f8f9fc] text-[#0f2040] border border-[#e4e7ee] rounded-xl text-xs font-semibold flex items-center gap-1 transition"
                          >
                            <Gift className="w-3.5 h-3.5 text-[#c8962e]" />
                            <span>View Gifts</span>
                          </button>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>

              {/* Modal Footer */}
              <div className="pt-3 border-t border-[#e4e7ee] flex items-center justify-between">
                <span className="text-xs text-[#6b7280]">
                  Total Excluded: <strong className="text-[#0f2040]">{excludedScopes.length} locations</strong>
                </span>
                <button
                  onClick={() => setWhyNotEligibleOpen(false)}
                  className="ld-btn-secondary"
                >
                  Close Reasons
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ISSUE TEST COUPONS MODAL (SANDBOX TESTING) */}
        {issueTestModalOpen && (
          <div
            className="ld-modal-overlay"
            onClick={() => !isIssuingTestCoupons && setIssueTestModalOpen(false)}
          >
            <div
              className="ld-modal-dialog max-w-xl w-full p-6 sm:p-8 space-y-6 border-purple-200"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Close Button */}
              {!isIssuingTestCoupons && (
                <button
                  onClick={() => setIssueTestModalOpen(false)}
                  className="absolute right-6 top-6 p-2 rounded-full text-[#6b7280] hover:text-[#0f2040] hover:bg-[#f1f3f8] transition"
                >
                  <X className="w-5 h-5" />
                </button>
              )}

              {/* Modal Header */}
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-purple-50 text-purple-700 border border-purple-200 flex items-center gap-1">
                    <FlaskConical className="w-3.5 h-3.5 text-purple-600" />
                    Sandbox Testing Tool
                  </span>
                  <span className="text-xs text-[#6b7280] font-mono">
                    {levelLabel(selectedLevel)} Level · <span title={`ID ${selectedZsmId}`}>{selectedZsmLabel}</span>
                  </span>
                </div>
                <h3 className="text-2xl font-black text-[#0f2040] mt-1.5 flex items-center gap-2">
                  Issue Test Customer Coupons
                </h3>
                <p className="text-xs text-[#6b7280] mt-1">
                  Assign test coupons to real customer records in the test database so the draw threshold unlocks naturally without bypassing eligibility logic.
                </p>

                {/* Environment Isolation Status Indicator */}
                <div className="mt-3">
                  {loadingTestEnvStatus ? (
                    <div className="flex items-center gap-2 text-xs text-[#6b7280]">
                      <RotateCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Verifying test database isolation...</span>
                    </div>
                  ) : testEnvStatus?.canIssueTestCoupons ? (
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Isolated Test DB: <strong>{testEnvStatus.database?.databaseName || 'verified'}</strong></span>
                      </span>
                      <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-[#f1f3f8] text-[#4b5563]">
                        Host: {testEnvStatus.database?.databaseHost || 'localhost'}
                      </span>
                      <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-purple-50 text-purple-700 border border-purple-200">
                        APP_ENV: {testEnvStatus.environment?.appEnv || 'test'}
                      </span>
                    </div>
                  ) : testEnvStatus && !testEnvStatus.canIssueTestCoupons ? (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900 text-xs flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">Production Protection Guard Active</p>
                        <p className="mt-0.5 text-red-700 leading-relaxed">
                          {testEnvStatus.rejectionReason || 'Test coupon issuance is prohibited in this environment.'}
                        </p>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Target Location / Scope Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#0f2040] flex items-center justify-between">
                  <span>Select Target Scope / Location:</span>
                  <span className="text-[11px] text-[#6b7280]">
                    {scopes.find(s => s.scope_id === testScopeId)?.customer_assigned_coupons || 0} customer coupons currently
                  </span>
                </label>
                <select
                  value={testScopeId || ''}
                  onChange={(e) => {
                    const newScId = Number(e.target.value);
                    setTestScopeId(newScId);
                    const targetScope = scopes.find(s => s.scope_id === newScId);
                    const minReq = targetScope?.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
                    const curr = targetScope?.customer_assigned_coupons || 0;
                    const needed = Math.max(1, minReq - curr);
                    setTestCouponsCount(needed > 0 ? needed : (selectedLevel === 'BSM' ? 250 : 10));
                    fetchRetailersForScope(newScId);
                  }}
                  className="w-full px-3.5 py-2.5 border border-[#e4e7ee] rounded-xl text-xs font-bold text-[#0f2040] bg-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  disabled={isIssuingTestCoupons}
                >
                  {scopes.map((s) => (
                    <option key={s.scope_id} value={s.scope_id}>
                      {s.scope_name} — {s.customer_assigned_coupons} / {s.min_coupons_required || 250} coupons {s.is_eligible ? '(Eligible)' : '(Locked)'}
                    </option>
                  ))}
                </select>
              </div>

              {/* Retailer Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#0f2040] flex items-center justify-between">
                  <span>Select Retailer (Issuing Merchant):</span>
                  {loadingRetailers && (
                    <span className="text-[11px] text-purple-600 flex items-center gap-1">
                      <RotateCw className="w-3 h-3 animate-spin" /> Loading retailers...
                    </span>
                  )}
                </label>
                <select
                  value={testRetailerId}
                  onChange={(e) => setTestRetailerId(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-3.5 py-2.5 border border-[#e4e7ee] rounded-xl text-xs font-bold text-[#0f2040] bg-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                  disabled={isIssuingTestCoupons || loadingRetailers}
                >
                  <option value="">Auto-select top paid retailer (Recommended)</option>
                  {testRetailersList.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.shop_name} ({r.owner_name}) — {r.unassigned_coupons} unassigned coupons
                    </option>
                  ))}
                </select>
              </div>

              {/* Coupons Count & Presets */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-[#0f2040]">
                  Number of Customer Coupons to Issue:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="5000"
                    value={testCouponsCount}
                    onChange={(e) => setTestCouponsCount(Math.max(1, Number(e.target.value)))}
                    className="w-32 px-3.5 py-2 border border-[#e4e7ee] rounded-xl text-xs font-bold text-[#0f2040] focus:outline-none focus:ring-2 focus:ring-purple-500"
                    disabled={isIssuingTestCoupons}
                  />
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[50, 100, 250].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTestCouponsCount(preset)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition ${testCouponsCount === preset
                          ? 'bg-purple-600 text-white'
                          : 'bg-[#f1f3f8] hover:bg-[#e4e7ee] text-[#0f2040]'
                          }`}
                        disabled={isIssuingTestCoupons}
                      >
                        +{preset}
                      </button>
                    ))}
                    {(() => {
                      const targetScope = scopes.find(s => s.scope_id === testScopeId);
                      const minReq = targetScope?.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
                      const curr = targetScope?.customer_assigned_coupons || 0;
                      const needed = Math.max(1, minReq - curr);
                      if (needed !== 50 && needed !== 100 && needed !== 250) {
                        return (
                          <button
                            type="button"
                            onClick={() => setTestCouponsCount(needed)}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition"
                            disabled={isIssuingTestCoupons}
                          >
                            Exact Needed ({needed})
                          </button>
                        );
                      }
                      return null;
                    })()}
                  </div>
                </div>
              </div>

              {/* Real-time Qualification Preview */}
              {(() => {
                const targetScope = scopes.find(s => s.scope_id === testScopeId);
                const minReq = targetScope?.min_coupons_required || (selectedLevel === 'BSM' ? 250 : 1);
                const curr = targetScope?.customer_assigned_coupons || 0;
                const projected = curr + testCouponsCount;
                const unlocksDraw = projected >= minReq;

                return (
                  <div className="p-4 bg-[#f8f9fc] rounded-xl border border-[#e4e7ee] space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[#6b7280]">Current Customer Coupons:</span>
                      <strong className="text-[#0f2040]">{curr} coupons</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6b7280]">Coupons Being Issued:</span>
                      <strong className="text-purple-700">+{testCouponsCount} coupons</strong>
                    </div>
                    <div className="flex justify-between pt-1 border-t border-[#e4e7ee]">
                      <span className="text-[#0f2040] font-bold">Projected Customer Total:</span>
                      <strong className="text-[#0f2040]">{projected} / {minReq} required</strong>
                    </div>
                    <div className="pt-1">
                      {unlocksDraw ? (
                        <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 font-bold flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span>Draw will be unlocked and eligible!</span>
                        </div>
                      ) : (
                        <div className="p-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 font-semibold flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 text-amber-600" />
                          <span>Still {minReq - projected} coupons required to reach threshold.</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Error Message */}
              {testIssueError && (
                <div className="p-3 bg-red-100 border border-red-300 text-red-800 rounded-xl text-xs font-semibold">
                  {testIssueError}
                </div>
              )}

              {/* Modal Actions */}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setIssueTestModalOpen(false)}
                  disabled={isIssuingTestCoupons}
                  className="ld-btn-secondary"
                >
                  Cancel
                </button>

                <button
                  onClick={handleExecuteIssueTestCoupons}
                  disabled={isIssuingTestCoupons || !testScopeId || testCouponsCount <= 0 || (testEnvStatus && !testEnvStatus.canIssueTestCoupons)}
                  className="px-6 py-2.5 rounded-xl font-bold text-xs shadow-md flex items-center gap-2 transition bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white hover:scale-[1.02] disabled:bg-[#d0d7de] disabled:text-[#8c959f] disabled:cursor-not-allowed"
                >
                  {isIssuingTestCoupons ? (
                    <>
                      <RotateCw className="w-4 h-4 animate-spin" />
                      <span>Issuing Test Coupons...</span>
                    </>
                  ) : (
                    <>
                      <FlaskConical className="w-4 h-4" />
                      <span>Issue Test Coupons</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Unmapped Retailers Diagnostic Modal */}
        {unmappedModalOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setUnmappedModalOpen(false)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full max-h-[85vh] overflow-hidden border border-[#e4e7ee] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-5 border-b border-[#e4e7ee] flex items-center justify-between bg-amber-50/70">
                <div>
                  <h3 className="text-lg font-black text-amber-950">
                    Unmapped Retailers Excluded from Draw Eligibility (<span title={`ID ${selectedZsmId}`}>{selectedZsmLabel}</span>)
                  </h3>
                  <p className="text-xs text-amber-800 mt-0.5">
                    Paid retailers with assigned customer coupons that fail the unified {levelLabel('BSM')} / location hierarchy rule.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setUnmappedModalOpen(false)}
                  className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-white transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-5">
                {loadingUnmapped ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-amber-600" />
                    Loading unmapped retailers...
                  </div>
                ) : unmappedRetailersList.length === 0 ? (
                  <p className="py-8 text-center text-sm text-slate-600">
                    No unmapped paid retailers with assigned coupons found for this {levelLabel('ZSM')}.
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-[#e4e7ee] rounded-xl">
                    <table className="ld-table text-xs">
                      <thead>
                        <tr>
                          <th>Retailer ID</th>
                          <th>Shop / Owner</th>
                          <th>Location</th>
                          <th className="text-right">Assigned Coupons</th>
                          <th>Failure Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {unmappedRetailersList.map((ur: any) => (
                          <tr key={ur.retailer_id}>
                            <td className="font-mono font-bold">#{ur.retailer_id}</td>
                            <td>
                              <div className="font-bold text-[#0f2040]">{ur.shop_name}</div>
                              <div className="text-[#6b7280]">{ur.owner_name || ur.contact_no}</div>
                            </td>
                            <td>{ur.location_name || (ur.location_id ? `#${ur.location_id}` : '—')}</td>
                            <td className="text-right font-bold text-amber-800">
                              {Number(ur.assigned_coupons_count || 0).toLocaleString('en-IN')}
                            </td>
                            <td className="text-red-700 font-medium">{ur.failure_reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Data Issues Diagnostic & Export Modal */}
        {dataIssuesModalOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setDataIssuesModalOpen(false)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl max-w-5xl w-full max-h-[85vh] overflow-hidden border border-[#e4e7ee] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-5 border-b border-[#e4e7ee] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-red-50/70">
                <div>
                  <h3 className="text-lg font-black text-red-950">
                    Draw Data Issues — Excluded Loans (<span title={`ID ${selectedZsmId}`}>{selectedZsmLabel}</span>)
                  </h3>
                  <p className="text-xs text-red-800 mt-0.5">
                    Loans with missing numbers, non-matching formats, or conflicting customer/retailer/branch mappings are excluded from every draw and never silently fixed.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <AdminExcelExportButton
                    onClick={handleExportDataIssuesExcel}
                    loading={exportingDataIssuesExcel}
                    disabled={dataIssuesList.length === 0}
                    size="sm"
                    label="Export Issues"
                  />
                  <button
                    type="button"
                    onClick={() => setDataIssuesModalOpen(false)}
                    className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-white transition"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {dataIssuesSummary && (
                <div className="px-5 py-3 bg-[#f8f9fc] border-b border-[#e4e7ee] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      ['ALL', `All (${dataIssuesSummary.total_issues || 0})`],
                      ['CONFLICT_MULTIPLE_CUSTOMERS', `Multi-Customer (${dataIssuesSummary.CONFLICT_MULTIPLE_CUSTOMERS || 0})`],
                      ['CONFLICT_MULTIPLE_RETAILERS', `Multi-Retailer (${dataIssuesSummary.CONFLICT_MULTIPLE_RETAILERS || 0})`],
                      ['CONFLICT_MULTIPLE_BRANCHES', `Multi-Branch (${dataIssuesSummary.CONFLICT_MULTIPLE_BRANCHES || 0})`],
                      ['JUNK_LOAN_NUMBER', `Junk Loan (${dataIssuesSummary.JUNK_LOAN_NUMBER || 0})`],
                      ['MISSING_LOAN_NUMBER', `Missing Loan (${dataIssuesSummary.MISSING_LOAN_NUMBER || 0})`],
                    ].map(([code, label]) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setDataIssuesTypeFilter(code)}
                        className={`px-2.5 py-1 rounded-lg font-bold transition ${dataIssuesTypeFilter === code
                          ? 'bg-[#0f2040] text-white'
                          : 'bg-white border border-[#e4e7ee] text-[#0f2040] hover:bg-slate-100'
                          }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={dataIssuesSearch}
                    onChange={(e) => setDataIssuesSearch(e.target.value)}
                    placeholder="Filter loan / coupon..."
                    className="px-3 py-1 border border-[#e4e7ee] rounded-lg text-xs text-[#0f2040] bg-white"
                  />
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-5">
                {loadingDataIssues ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-red-600" />
                    Scanning draw pool for conflicts and invalid loan numbers...
                  </div>
                ) : (() => {
                  const rows = dataIssuesList.filter((i: any) => {
                    if (dataIssuesTypeFilter !== 'ALL' && i.type !== dataIssuesTypeFilter) return false;
                    if (dataIssuesSearch.trim()) {
                      const q = dataIssuesSearch.trim().toLowerCase();
                      return (
                        String(i.loan_number || '').toLowerCase().includes(q) ||
                        String(i.detail || '').toLowerCase().includes(q) ||
                        (i.coupon_ids || []).some((c: string) => c.toLowerCase().includes(q))
                      );
                    }
                    return true;
                  });
                  if (rows.length === 0) {
                    return (
                      <p className="py-8 text-center text-sm text-slate-600">
                        No excluded data issues match this filter.
                      </p>
                    );
                  }
                  return (
                    <div className="overflow-x-auto border border-[#e4e7ee] rounded-xl">
                      <table className="ld-table text-xs">
                        <thead>
                          <tr>
                            <th>Type</th>
                            <th>Loan Number</th>
                            <th>Customers</th>
                            <th>Retailers / Locations</th>
                            <th>Coupons</th>
                            <th>Detail</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.slice(0, 250).map((issue: any, idx: number) => (
                            <tr key={`${issue.type}-${issue.loan_number || idx}-${idx}`}>
                              <td className="font-mono font-bold text-red-700 whitespace-nowrap">{issue.type}</td>
                              <td className="font-mono font-bold text-[#0f2040]">{issue.loan_number || '(Missing)'}</td>
                              <td>{(issue.customer_names || issue.customer_ids || []).join(', ') || '—'}</td>
                              <td>
                                <div>{(issue.retailer_names || issue.retailer_ids || []).join(', ') || '—'}</div>
                                <div className="text-[11px] text-[#6b7280]">{(issue.location_names || []).join(', ')}</div>
                              </td>
                              <td className="font-mono">{(issue.coupon_ids || []).slice(0, 3).join(', ')}{(issue.coupon_ids || []).length > 3 ? ` +${issue.coupon_ids.length - 3}` : ''}</td>
                              <td className="text-slate-700">{issue.detail}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
