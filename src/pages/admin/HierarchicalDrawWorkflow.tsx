import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { SoundBlockedDot, primeAudio, useAudioUnlock } from '../../hooks/useAudioUnlock';
import { useAutoScrollAnnouncement } from '../../hooks/useAutoScrollAnnouncement';
import { io, Socket } from 'socket.io-client';
import {
  Trophy,
  CheckCircle2,
  Lock,
  Play,
  RotateCw,
  LogOut,
  ChevronRight,
  ArrowRight,
  MapPin,
  FileText,
  AlertCircle,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Store,
  Ticket,
  Gift,
  X
} from 'lucide-react';
import SpinWheel, { WheelSegment } from '../../components/draw/SpinWheel';
import { isInterruptedItem } from '../../utils/drawInterrupted';
import { useWheelFit } from '../../components/draw/useWheelFit';
import { getSpinDurationMs } from '../../utils/spinDuration';
import { estimateClockOffsetMs, computeSpinTiming } from '../../utils/spinSync';
import { acknowledgeBatch, isBatchAcknowledged } from '../../utils/acknowledgedBatches';
import '../../styles/draw-tokens.css';
import Confetti from '../../components/draw/Confetti';
import PrizeVideoBackdrop from '../../components/draw/PrizeVideoBackdrop';
import PrizeVideoReveal from '../../components/draw/PrizeVideoReveal';
import ThankYouScreen from '../../components/draw/ThankYouScreen';
import { operatorShowsThankYou, isThankYouPreview } from '../../utils/thankYou';
import { firstVideoWinner, prizeVideoFor, prizeVideoHasSound, prizeRevealLabel, revealScopeText, revealHierarchyText } from '../../utils/prizeVideos';
import { sortByPrizeDisplay, sortWinnersForDisplay } from '../../utils/prizeDisplayOrder';
import { levelLabel, levelPluralLabel } from '../../utils/levelLabels';
import { isJwtExpired } from '../../utils/authSession';
import DrawPasscodeScreen, { clearDrawOperatorSession, getAdminSessionJwt, getDrawOperatorToken, lockDrawScreen } from '../../components/draw/DrawPasscodeScreen';
import { countNoun } from '../../utils/plural';
import { useDrawsLocked, isDrawsLockedResponse, DRAWS_LOCKED_UI_MESSAGE } from '../../hooks/useDrawsLocked';

export type DrawLevel = 'BSM' | 'ASM' | 'RSM' | 'ZSM';

export interface WorkflowOperator {
  id: number;
  role: 'BSM' | 'ASM' | 'RSM' | 'ZSM' | 'ADMIN' | 'draw_operator';
  name: string;
  fullName: string;
  phone: string;
  /** null: campaign-wide operator (every ZSM). */
  zsmId: number | null;
  allowedLevels: DrawLevel[];
  assignedLocationIds: number[];
}

export interface LocationItem {
  location_id: number;
  location_name: string;
  zsm_id?: number;
  zsm_name?: string;
  allocation_missing?: boolean;
  allocation_missing_prizes?: string[];
  bsm_id: number | null;
  bsm_name: string | null;
  customer_assigned_coupons: number;
  excluded_no_loan_number_count?: number;
  min_coupons_required: number;
  meets_threshold: boolean;
  condition_name: string;
  total_gifts: number;
  is_completed: boolean;
  is_eligible: boolean;
  active_batch?: any | null;
  completed_batch?: any | null;
}

export interface ScopeItem {
  scope_id: number;
  /** Diamond only: 'MAIN' (e.g. 116 prizes) or a separate draw such as 'THAR' */
  sub_draw?: string;
  /** Diamond separate draw waiting for its main draw */
  is_locked?: boolean;
  lock_reason?: string | null;
  scope_name: string;
  zsm_id?: number;
  zsm_name?: string;
  allocation_missing?: boolean;
  allocation_missing_prizes?: string[];
  total_gifts: number;
  prize_name: string;
  customer_assigned_coupons: number;
  excluded_no_loan_number_count?: number;
  is_completed: boolean;
  is_eligible: boolean;
  active_batch?: any | null;
  completed_batch?: any | null;
}

export interface CampaignLevelProgress {
  level: DrawLevel;
  total: number;
  completed: number;
  pending: number;
  allocation_missing: number;
  by_zsm: { zsm_id: number; zsm_name: string; total: number; completed: number; pending: number; allocation_missing: number }[];
  label: string;
}

export interface WorkflowStatus {
  success: boolean;
  /** Campaign-wide status: null (every active ZSM). */
  zsmId: number | null;
  zsms?: { zsm_id: number; zsm_name: string }[];
  progress?: Record<DrawLevel, CampaignLevelProgress>;
  currentActiveLevel: DrawLevel;
  allLevelsCompleted: boolean;
  /** DRAW_ENFORCE_LEVEL_ORDER on the server; false = every level can be drawn in any order */
  levelOrderEnforced?: boolean;
  unmapped_retailers_count?: number;
  unmapped_coupons_count?: number;
  unmapped_retailers?: any[];
  bsm: {
    isCompleted: boolean;
    totalEligible: number;
    completedCount: number;
    progressLabel?: string;
    pendingLocations: LocationItem[];
    completedLocations: LocationItem[];
    eligibleLocations?: LocationItem[];
    allLocations: LocationItem[];
  };
  asm: {
    isCompleted: boolean;
    canAdvance: boolean;
    lockReason: string | null;
    completedCount: number;
    progressLabel?: string;
    scopes: ScopeItem[];
    pendingScopes: ScopeItem[];
  };
  rsm: {
    isCompleted: boolean;
    canAdvance: boolean;
    lockReason: string | null;
    completedCount: number;
    progressLabel?: string;
    scopes: ScopeItem[];
    pendingScopes: ScopeItem[];
  };
  zsm: {
    isCompleted: boolean;
    canAdvance: boolean;
    lockReason: string | null;
    completedCount: number;
    progressLabel?: string;
    scopes: ScopeItem[];
    pendingScopes: ScopeItem[];
  };
}

/** True when the server enforces Silver -> Gold -> Platinum -> Diamond (old servers without the field: yes). */
const isLevelOrderOn = (wf: WorkflowStatus | null | undefined): boolean => (wf ? wf.levelOrderEnforced !== false : true);

/** Level locked by the campaign order (never when the server does not enforce the order). */
const isLevelOrderLocked = (wf: WorkflowStatus | null | undefined, lvl: DrawLevel): boolean => {
  if (!wf || !isLevelOrderOn(wf)) return false;
  if (lvl === 'ASM') return !wf.bsm.isCompleted;
  if (lvl === 'RSM') return !wf.bsm.isCompleted || !wf.asm.isCompleted;
  if (lvl === 'ZSM') return !wf.bsm.isCompleted || !wf.asm.isCompleted || !wf.rsm.isCompleted;
  return false;
};

export interface HierarchicalDrawWorkflowProps {
  onSwitchToLegacy?: () => void;
}

const DEFAULT_SEGMENTS: WheelSegment[] = [
  { id: '1', couponId: 'DM-01', customerName: 'Dhanlakshmi', color: '#b91c1c' },
  { id: '2', couponId: 'DM-02', customerName: 'Dhanlakshmi', color: '#1d4ed8' },
  { id: '3', couponId: 'DM-03', customerName: 'Dhanlakshmi', color: '#b45309' },
  { id: '4', couponId: 'DM-04', customerName: 'Dhanlakshmi', color: '#047857' },
  { id: '5', couponId: 'DM-05', customerName: 'Dhanlakshmi', color: '#6d28d9' },
  { id: '6', couponId: 'DM-06', customerName: 'Dhanlakshmi', color: '#c2410c' },
  { id: '7', couponId: 'DM-07', customerName: 'Dhanlakshmi', color: '#0f766e' },
  { id: '8', couponId: 'DM-08', customerName: 'Dhanlakshmi', color: '#be185d' },
];

// Admin session JWT used strictly for optional non-draw UI checks (e.g. ?preview=thankyou), NEVER for draw auth.
const getAdminSessionToken = (): string => getAdminSessionJwt();

/**
 * Token for the draw API calls: strictly the independent Draw Operator JWT from sessionStorage.
 * Admin login tokens are NEVER used as a fallback or substitute for Draw Operator authentication.
 */
const getAuthToken = (): string => {
  if (typeof window === 'undefined') return '';
  return getDrawOperatorToken();
};

/** True when this tab holds an unexpired independent Draw Operator session. */
const hasUsableDrawSession = (): boolean => Boolean(getAuthToken());

/** A list item that can be drawn now: not completed and not locked (an in-progress draw always counts). */
/** Heartbeat of the controlling screen (server: src/server/drawLiveLock.ts, stale after 20 s). */
const DRAW_HEARTBEAT_MS = 5000;

const isDrawableItem = (item: any): boolean =>
  Boolean(item) && (Boolean(item.active_batch) || (!item.is_completed && !item.is_locked));

/**
 * List order of a draw item: 0 = drawable (the 116-prize / main draws before separate draws such as Thar),
 * 1 = locked (e.g. Thar waiting for both 116-prize draws), 2 = completed.
 */
const drawItemRank = (item: any): number => {
  if (isDrawableItem(item)) return String(item?.sub_draw || 'MAIN').toUpperCase() === 'MAIN' ? 0 : 1;
  return item?.is_completed ? 3 : 2;
};

/** Drawable first, then locked, then completed; the server order is kept within each group. */
const sortDrawItems = <T,>(items: T[]): T[] =>
  items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => drawItemRank(a.item) - drawItemRank(b.item) || a.idx - b.idx)
    .map((x) => x.item);

/** Pending items of a level, drawable first (locked separate draws after them). */
const getPendingForLevel = (wf: WorkflowStatus | null, level: DrawLevel): any[] => {
  if (!wf) return [];
  if (level === 'BSM') return sortDrawItems(wf.bsm?.pendingLocations || []);
  if (level === 'ASM') return sortDrawItems(wf.asm?.pendingScopes || []);
  if (level === 'RSM') return sortDrawItems(wf.rsm?.pendingScopes || []);
  return sortDrawItems(wf.zsm?.pendingScopes || []);
};

/** List key of the first drawable item of a level (never a locked one); null when none can be drawn. */
const firstDrawableId = (wf: WorkflowStatus | null, level: DrawLevel): string | null => {
  const first = getPendingForLevel(wf, level).find(isDrawableItem);
  return first ? getIdForLevelItem(first, level) : null;
};

/** Short dropdown note of a locked item. */
const lockedOptionNote = (item: any): string =>
  String(item?.sub_draw || 'MAIN').toUpperCase() === 'MAIN'
    ? `(${item?.lock_reason || 'locked'})`
    : '(opens after both 116-prize draws)';

/**
 * List key of one draw: the location id (Silver) or scope id, plus ":<SUB_DRAW>" for a separate
 * Diamond draw (e.g. "472:THAR"), so a Diamond's 116-prize draw and its Thar draw are distinct items.
 */
const getIdForLevelItem = (item: any, level: DrawLevel): string => {
  const id = String(Number(level === 'BSM' ? item?.location_id : item?.scope_id) || '');
  const sub = level === 'ZSM' ? String(item?.sub_draw || 'MAIN').toUpperCase() : 'MAIN';
  return id && sub !== 'MAIN' ? `${id}:${sub}` : id;
};

/** Numeric scope id and sub-draw of a list key. */
const parseDrawKey = (key: string | number | null | undefined): { scopeId: number; subDraw: string } => {
  const [id, sub] = String(key ?? '').split(':');
  return { scopeId: Number(id) || 0, subDraw: (sub || 'MAIN').toUpperCase() };
};

const getActiveScopeKey = (scope: { scopeId: number; subDraw?: string } | null): string | null =>
  scope?.scopeId ? (scope.subDraw && scope.subDraw !== 'MAIN' ? `${scope.scopeId}:${scope.subDraw}` : String(scope.scopeId)) : null;

/** The winner's drawn loan number (winners.loan_number), trimmed; '' when absent. */
const getWinnerLoanNumber = (w: any): string => {
  const v = w?.loan_number ?? w?.loanNumber;
  return v === null || v === undefined ? '' : String(v).trim();
};

/** The ZSM a list item belongs to (campaign-wide lists hold every ZSM's scopes). */
const getZsmIdForLevelItem = (item: any): number | null =>
  item?.zsm_id !== undefined && item?.zsm_id !== null ? Number(item.zsm_id) : null;

/** Visible name of a draw for button / status text: "Silver", "Gold", "Platinum", "Diamond", or "Thar". */
const drawKindLabel = (level: DrawLevel, subDraw?: string | null): string => {
  const sub = String(subDraw || 'MAIN').toUpperCase();
  if (sub === 'MAIN') return levelLabel(level);
  return sub.charAt(0) + sub.slice(1).toLowerCase();
};

/** START waits this long for the server before offering Retry (the draw is never created twice). */
const START_SLOW_AFTER_MS = 30000;

const getNameForLevelItem = (item: any, level: DrawLevel): string =>
  level === 'BSM' ? item?.location_name || 'Location' : item?.scope_name || 'Scope';

/**
 * Local copy of the status with the just-drawn scope marked Completed, shown right after NEXT while
 * the server copy is refreshed in the background (the server copy replaces it as soon as it arrives).
 */
/** Longest the draw list request may take before the screen offers Retry. */
const STATUS_REQUEST_TIMEOUT_MS = 15000;
/** Requests for the selected scope (gifts): 15 s each, one automatic retry. */
const SCOPE_REQUEST_TIMEOUT_MS = 15000;

const markScopeCompletedLocally = (wf: WorkflowStatus, level: DrawLevel, drawKey: string): WorkflowStatus => {
  const scopeId = parseDrawKey(drawKey).scopeId;
  const done = <T extends { is_completed: boolean; is_eligible: boolean }>(item: T): T => ({
    ...item,
    is_completed: true,
    is_eligible: false,
    active_batch: null
  });
  if (level === 'BSM') {
    const match = (l: LocationItem) => Number(l.location_id) === scopeId;
    const drawn = wf.bsm.allLocations.find(match);
    if (!drawn) return wf;
    const alreadyCompleted = wf.bsm.completedLocations.some(match);
    return {
      ...wf,
      bsm: {
        ...wf.bsm,
        pendingLocations: wf.bsm.pendingLocations.filter((l) => !match(l)),
        completedLocations: alreadyCompleted
          ? wf.bsm.completedLocations.map((l) => (match(l) ? done(l) : l))
          : [...wf.bsm.completedLocations, done(drawn)],
        eligibleLocations: wf.bsm.eligibleLocations?.map((l) => (match(l) ? done(l) : l)),
        allLocations: wf.bsm.allLocations.map((l) => (match(l) ? done(l) : l)),
        completedCount: wf.bsm.completedCount + (alreadyCompleted ? 0 : 1)
      }
    };
  }
  const key = level === 'ASM' ? 'asm' : level === 'RSM' ? 'rsm' : 'zsm';
  const lvl = wf[key];
  const match = (s: ScopeItem) => getIdForLevelItem(s, level) === drawKey;
  const drawn = lvl.scopes.find(match);
  if (!drawn) return wf;
  return {
    ...wf,
    [key]: {
      ...lvl,
      scopes: lvl.scopes.map((s) => (match(s) ? done(s) : s)),
      pendingScopes: lvl.pendingScopes.filter((s) => !match(s)),
      completedCount: lvl.completedCount + (drawn.is_completed ? 0 : 1)
    }
  };
};

export default function HierarchicalDrawWorkflow(_props: HierarchicalDrawWorkflowProps) {
  // --- SIMPLE ACCESS KEY STATE (START123) ---
  const [operator, setOperator] = useState<WorkflowOperator | null>(() => {
    try {
      const saved = sessionStorage.getItem('draw_access_verified');
      const savedOp = sessionStorage.getItem('workflow_operator');
      if (saved !== 'true' || !savedOp) return null;
      // An expired or missing draw-key token requires entering the Draw Operator passcode again
      if (!hasUsableDrawSession()) {
        clearDrawOperatorSession();
        return null;
      }
      const parsed = JSON.parse(savedOp);
      if (String(parsed?.role || '').toLowerCase() !== 'draw_operator') {
        clearDrawOperatorSession();
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });


  // Shown on the draw-key screen after the draw-key session ended (expired token)
  const [accessNotice, setAccessNotice] = useState<string>('');

  // The draw-key session lasts 12 h (token expiry): once it has expired the screen asks for the key again
  useEffect(() => {
    if (!operator || operator.role !== 'draw_operator') return;
    const id = window.setInterval(() => {
      if (!hasUsableDrawSession()) {
        clearDrawOperatorSession();
        setAccessNotice('Draw access has expired. Please enter the draw key again.');
        setOperator(null);
      }
    }, 30000);
    return () => window.clearInterval(id);
  }, [operator]);

  // --- SEQUENTIAL WORKFLOW DATA ---
  const [activeLevel, setActiveLevel] = useState<DrawLevel>('BSM');
  const [status, setStatus] = useState<WorkflowStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState<boolean>(false);
  // Background refresh of a list that is already on screen (small spinner, no blocking loader)
  const [statusRefreshing, setStatusRefreshing] = useState<boolean>(false);
  // The last list refresh failed or timed out: "Couldn't refresh — Retry" instead of an endless loader
  const [statusRefreshFailed, setStatusRefreshFailed] = useState<boolean>(false);
  const statusRequestSeqRef = useRef<number>(0);
  const [errorMessage, setErrorMessage] = useState<string>('');
  // DRAW LOCK (DB-only, server answers 423): banner + START disabled for a NEW draw; resume stays allowed
  const { drawsLocked, refreshDrawsLocked } = useDrawsLocked();

  // --- POPUP & SELECTION STATE ---
  const [showLocationPopup, setShowLocationPopup] = useState<boolean>(false);
  const [selectedScopeId, setSelectedScopeId] = useState<string | null>(null);
  // Gifts of the selected scope. Only the answer for the CURRENT selection (key) is ever shown.
  const [prizesPreview, setPrizesPreview] = useState<{ key: string; state: 'loading' | 'ok' | 'error'; prizes: any[]; error: string }>(
    { key: '', state: 'ok', prizes: [], error: '' }
  );
  const [prizesReloadNonce, setPrizesReloadNonce] = useState<number>(0);
  const [startingBatch, setStartingBatch] = useState<boolean>(false);
  // Draw being prepared by START ("Preparing Gold draw…") and whether it is taking longer than usual
  const [startingKind, setStartingKind] = useState<string>('');
  const [startSlow, setStartSlow] = useState<boolean>(false);

  // --- ACTIVE LOCATION / BATCH DRAW STATE ---
  const [activeScope, setActiveScope] = useState<{
    drawLevel: DrawLevel;
    scopeId: number;
    /** Diamond only: 'MAIN' or a separate draw such as 'THAR' */
    subDraw?: string;
    scopeName: string;
    bsmName?: string | null;
  } | null>(null);
  const [prizesList, setPrizesList] = useState<any[]>([]);
  const [activeBatch, setActiveBatch] = useState<{
    batchId: string;
    totalWinnersCount: number;
    revealedWinnersCount: number;
    currentWinner: any | null;
    revealedWinners: any[];
    isCompleted: boolean;
  } | null>(null);

  // --- PRESENTATION SCREENS: SELECTING_LOCATION vs WHEEL_READY vs WINNERS_SCREEN ---
  type PresentationStage = 'SELECTING_LOCATION' | 'WHEEL_READY' | 'WINNERS_SCREEN';
  const [stage, setStage] = useState<PresentationStage>('SELECTING_LOCATION');
  const [wheelSegments, setWheelSegments] = useState<WheelSegment[]>(DEFAULT_SEGMENTS);
  const [winningIndex, setWinningIndex] = useState<number>(0);
  const [isSpinning, setIsSpinning] = useState<boolean>(false);
  const [isFinalizingDraw, setIsFinalizingDraw] = useState<boolean>(false);
  const [loadingNext, setLoadingNext] = useState<boolean>(false);
  const [showConfetti, setShowConfetti] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  // bumped when a Resume is armed: the wheel may already be on screen (socket event) before the request ends
  const [resumeArmed, setResumeArmed] = useState<number>(0);

  // Duplicate-execution / double-click mutexes
  const drawExecutionLockRef = useRef<boolean>(false);
  const startBatchLockRef = useRef<boolean>(false);
  // Latest START attempt: a Retry supersedes a slow attempt, whose late answer is then ignored
  const startAttemptRef = useRef<number>(0);
  // One START press and its Retries: the first answer that succeeds is used (a slow first request may
  // still finish after Retry); an error is shown only when no request of this START is still open.
  const startSessionRef = useRef<{ id: number; open: number; done: boolean; level?: DrawLevel; scopeId?: number; subDraw?: string }>({
    id: 0,
    open: 0,
    done: true
  });
  const lastStartRef = useRef<{ level: DrawLevel; key: string; resume?: boolean } | null>(null);

  // Multi-device live synchronization (controller vs follower + server-time spin catch-up)
  const socketRef = useRef<Socket | null>(null);
  const clockOffsetRef = useRef<number>(0);
  const controllerBatchIdRef = useRef<string | null>(
    typeof window !== 'undefined' ? sessionStorage.getItem('draw_controller_batch_id') : null
  );
  const [controllerBatchId, setControllerBatchId] = useState<string | null>(() =>
    typeof window !== 'undefined' ? sessionStorage.getItem('draw_controller_batch_id') : null
  );
  const [activeRemoteDraw, setActiveRemoteDraw] = useState<{
    batchId: string;
    drawLevel: DrawLevel;
    scopeId: number;
    scopeName: string;
    bsmName?: string | null;
    isSpinning: boolean;
    isBatchCompleted: boolean;
  } | null>(null);
  // The batch a live device controls on the live stage right now (null: nothing, or winners showing)
  const liveBatchId = activeRemoteDraw && !activeRemoteDraw.isBatchCompleted ? activeRemoteDraw.batchId : null;
  // "Resume draw": the resumed batch spins by itself as soon as its wheel is on screen
  const resumeSpinBatchRef = useRef<string | null>(null);
  const resumeSpinTriesRef = useRef<number>(0);
  const handleClickDrawRef = useRef<() => void>(() => { });
  const [spinStartedAtLocalMs, setSpinStartedAtLocalMs] = useState<number | null>(null);
  const lastSpinKeyRef = useRef<string>('');
  const pendingRemoteCompletedRef = useRef<any | null>(null);
  // Batch whose winners screen this tab left with NEXT (its own CLEAR_LIVE_SCREEN echo is then a no-op)
  const nextPressedBatchIdRef = useRef<string>('');
  const stageRef = useRef<PresentationStage>('SELECTING_LOCATION');
  const isSpinningRef = useRef<boolean>(false);
  stageRef.current = stage;
  isSpinningRef.current = isSpinning;

  const setControllerOwner = useCallback((batchId: string | null) => {
    controllerBatchIdRef.current = batchId;
    setControllerBatchId(batchId);
    if (typeof window !== 'undefined') {
      if (batchId) {
        sessionStorage.setItem('draw_controller_batch_id', batchId);
      } else {
        sessionStorage.removeItem('draw_controller_batch_id');
      }
    }
  }, []);

  const updateClockOffset = useCallback((serverTimeMs?: number | null, rttMs = 0) => {
    const offset = estimateClockOffsetMs(serverTimeMs, Date.now(), rttMs);
    if (offset !== null) {
      clockOffsetRef.current = offset;
    }
  }, []);

  // Audio & Fullscreen
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [audioBlocked, setAudioBlocked] = useState<boolean>(false);
  const [videoAudioUnlockKey, setVideoAudioUnlockKey] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const tickAudioRef = useRef<HTMLAudioElement | null>(null);
  const winAudioRef = useRef<HTMLAudioElement | null>(null);
  // Wheel spin phase (spin request in flight or wheel turning): the DRAW button is hidden, not replaced.
  const isWheelSpinPhase = (isSpinning || actionLoading) && !isFinalizingDraw;
  // Batches whose winner-reveal cheer already played (no replay on re-render / re-entry)
  const cheeredBatchIdsRef = useRef<Set<string>>(new Set());

  // Determine active prize and Thar special exception
  const activePrizeName =
    activeBatch?.currentWinner?.prize_name ||
    activeBatch?.revealedWinners?.[0]?.prize_name ||
    prizesList[0]?.name ||
    (activeLevel === 'ASM' ? 'Honda Activa' : activeLevel === 'RSM' ? 'Maruti Alto Car' : 'Lucky Draw Prize');

  // Prize video (Thar / Alto / Honda Activa, src/utils/prizeVideos.ts): loaded hidden from the spin
  // start, so it is ready at the reveal; shown behind the winners on the winners screen.
  const winnersVideo = firstVideoWinner(activeBatch?.revealedWinners);
  const spinVideoSrc = prizeVideoFor(
    activeBatch?.currentWinner?.prize_name || activePrizeName,
    activeBatch?.currentWinner?.prize_id
  );
  const [preloadVideo, setPreloadVideo] = useState<{ batchId: string; src: string } | null>(null);
  useEffect(() => {
    if (isWheelSpinPhase && spinVideoSrc && activeBatch?.batchId) {
      setPreloadVideo((prev) =>
        prev?.batchId === activeBatch.batchId && prev.src === spinVideoSrc ? prev : { batchId: activeBatch.batchId, src: spinVideoSrc }
      );
    }
  }, [isWheelSpinPhase, spinVideoSrc, activeBatch?.batchId]);
  const winnersScreenShowing = stage === 'WINNERS_SCREEN' && Boolean(activeBatch?.isCompleted);
  const prizeVideoActive = winnersScreenShowing && Boolean(winnersVideo);
  const prizeVideoSrc =
    (winnersScreenShowing ? winnersVideo?.src : null) ||
    (preloadVideo && preloadVideo.batchId === activeBatch?.batchId ? preloadVideo.src : null);
  // ONE winner with a prize video: broadcast-style reveal (video as the hero, lower-third, NEXT pill).
  // A video that cannot play falls back to the normal winners screen.
  const [failedVideoSrc, setFailedVideoSrc] = useState<string | null>(null);
  const revealMode =
    prizeVideoActive && (activeBatch?.revealedWinners?.length || 0) === 1 && failedVideoSrc !== winnersVideo?.src;

  const isTharPrize = [
    activePrizeName,
    activeBatch?.currentWinner?.prize_name,
    prizesList[0]?.name
  ]
    .filter(Boolean)
    .some((name) => String(name).toLowerCase().includes('thar'));

  // Wheel sized from the space the wheel screen really has (header, title, countdown, slot machine
  // and DRAW button keep their size; the wheel takes the rest), so nothing scrolls at any size.
  const wheelStageElRef = useRef<HTMLElement | null>(null);
  const wheelContentElRef = useRef<HTMLDivElement | null>(null);
  const winnersScrollRef = useRef<HTMLDivElement | null>(null);
  const wheelScreenActive = stage === 'WHEEL_READY' && Boolean(activeBatch) && !activeBatch?.isCompleted;
  const { size: wheelSize, symmetric: wheelSymmetric } = useWheelFit(wheelStageElRef, wheelContentElRef, {
    active: wheelScreenActive,
    allowSymmetric: true,
    hasRail: isTharPrize,
    initial: 480,
  });

  // Preload BOTH spinning tick-tack sound and winner-reveal cheer on mount
  useEffect(() => {
    if (typeof Audio === 'undefined') return;
    if (!winAudioRef.current) {
      const audio = new Audio('/cheer.mp3');
      audio.preload = 'auto';
      audio.load();
      winAudioRef.current = audio;
    }
    if (!tickAudioRef.current) {
      const tick = new Audio('/assets/tick-tack.mp3');
      tick.preload = 'auto';
      tick.loop = true;
      tick.load();
      tickAudioRef.current = tick;
    }
    return () => {
      if (tickAudioRef.current) {
        tickAudioRef.current.pause();
        tickAudioRef.current.currentTime = 0;
      }
      if (winAudioRef.current) {
        winAudioRef.current.pause();
        winAudioRef.current.currentTime = 0;
      }
    };
  }, []);

  const stopTickAudio = useCallback(() => {
    if (tickAudioRef.current) {
      tickAudioRef.current.pause();
      tickAudioRef.current.currentTime = 0;
    }
  }, []);

  // Muting silences both spinning sound and winner cheer immediately
  useEffect(() => {
    if (isMuted) {
      if (winAudioRef.current) {
        winAudioRef.current.pause();
        winAudioRef.current.currentTime = 0;
      }
      stopTickAudio();
    }
  }, [isMuted, stopTickAudio]);

  const playSound = useCallback(
    (type: 'tick' | 'win') => {
      if (isMuted) return;
      try {
        if (type === 'win') {
          if (!winAudioRef.current) winAudioRef.current = new Audio('/cheer.mp3');
          winAudioRef.current.loop = false;
          winAudioRef.current.currentTime = 0;
          winAudioRef.current.play().catch(() => {
            setAudioBlocked(true);
          });
        } else if (type === 'tick') {
          if (!tickAudioRef.current) tickAudioRef.current = new Audio('/assets/tick-tack.mp3');
          tickAudioRef.current.loop = true;
          tickAudioRef.current.currentTime = 0;
          tickAudioRef.current.play().catch(() => {
            setAudioBlocked(true);
          });
        }
      } catch {
        // Ignore audio autoplay fallback
      }
    },
    [isMuted]
  );

  // Autoplay blocked: the next click / tap / key anywhere (or the sound icon) unlocks audio silently.
  const unlockAudio = (unmute = false) => {
    setAudioBlocked(false);
    if (unmute) setIsMuted(false);
    setVideoAudioUnlockKey((k) => k + 1);
    primeAudio(winAudioRef.current);
    const tick = tickAudioRef.current;
    if (tick) {
      if (isSpinningRef.current && (unmute || !isMuted)) {
        tick.loop = true;
        tick.play().catch(() => { });
      } else {
        primeAudio(tick);
      }
    }
  };
  useAudioUnlock(audioBlocked, () => unlockAudio(false));
  /** The existing sound icon: unlocks (and unmutes) while audio is blocked, else toggles mute. */
  const handleSoundIcon = () => {
    if (audioBlocked) unlockAudio(true);
    else {
      if (isMuted) setVideoAudioUnlockKey((k) => k + 1);
      setIsMuted(!isMuted);
    }
  };

  /** Winner-reveal cheer: once per batch, respecting the mute button. */
  const playWinnerCheer = useCallback(
    (batchId: string | null | undefined) => {
      const key = String(batchId || '');
      if (key && cheeredBatchIdsRef.current.has(key)) return;
      if (key) cheeredBatchIdsRef.current.add(key);
      playSound('win');
    },
    [playSound]
  );

  // Full screen on the whole page; the icon follows the real state (Esc / F11 exits included)
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => { });
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => { });
    }
  };

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement);
    onFullscreenChange();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // The level on screen NOW (a list answer that arrives after a level switch must use the new level)
  const activeLevelRef = useRef<DrawLevel>(activeLevel);
  activeLevelRef.current = activeLevel;

  // --- FETCH WORKFLOW STATUS ---
  const fetchStatus = useCallback(
    async (
      openPopupIfRequested = false,
      syncLevelToCurrent = false,
      background = false
    ): Promise<WorkflowStatus | null> => {
      // Only the latest request may update the screen
      const seq = ++statusRequestSeqRef.current;
      const isLatest = () => seq === statusRequestSeqRef.current;
      // A hung request must never leave the list loading forever
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), STATUS_REQUEST_TIMEOUT_MS) : null;
      try {
        setStatusRefreshFailed(false);
        if (background) setStatusRefreshing(true);
        else setStatusLoading(true);
        const token = getAuthToken();
        // Campaign-wide status: every active ZSM in one list
        const res = await fetch('/api/draw/workflow/status', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          ...(controller ? { signal: controller.signal } : {})
        });
        if (res.status === 401 || res.status === 403) {
          // Draw Operator token was refused (expired / invalid): end the draw-key session only,
          // never touching any Admin session in the browser.
          if (isLatest()) {
            clearDrawOperatorSession();
            setOperator(null);
            setAccessNotice('Draw access has expired. Please enter the draw key again.');
          }
          return null;
        }
        const data: WorkflowStatus = await res.json();
        if (!isLatest()) return null;

        if (data.success) {
          setStatus(data);

          const levelNow = activeLevelRef.current;
          const isCurrentLocked = isLevelOrderLocked(data, levelNow);

          const shouldSync = syncLevelToCurrent || isCurrentLocked;
          const targetLevel = shouldSync ? data.currentActiveLevel || 'BSM' : levelNow;
          if (shouldSync) {
            setActiveLevel(targetLevel);
          }

          const targetPending = getPendingForLevel(data, targetLevel);
          const firstId = firstDrawableId(data, targetLevel);
          if (background && !shouldSync) {
            // Keep the operator's current choice if it can still be drawn (never keep a locked item)
            setSelectedScopeId((prev) =>
              prev !== null &&
                targetPending.some((it) => getIdForLevelItem(it, targetLevel) === prev && isDrawableItem(it))
                ? prev
                : firstId
            );
          } else {
            setSelectedScopeId(firstId);
          }

          // Never open the list over a draw that is on stage (a reload restores the wheel before this answer arrives)
          if (openPopupIfRequested && stageRef.current === 'SELECTING_LOCATION' && !isSpinningRef.current) {
            setShowLocationPopup(true);
          }
          return data;
        } else {
          setStatusRefreshFailed(true);
          if (!background) setErrorMessage('Failed to load draw workflow status.');
          return null;
        }
      } catch (err: any) {
        if (isLatest()) {
          setStatusRefreshFailed(true);
          if (!background) {
            setErrorMessage(
              err?.name === 'AbortError'
                ? 'Loading the draw list timed out. Please try again.'
                : err.message || 'Network error loading draw status.'
            );
          }
        }
        return null;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (isLatest()) {
          setStatusLoading(false);
          setStatusRefreshing(false);
        }
      }
    },
    [operator, activeLevel]
  );

  const initialFetchDoneRef = useRef<boolean>(false);
  useEffect(() => {
    if (operator && !initialFetchDoneRef.current) {
      initialFetchDoneRef.current = true;
      fetchStatus(true, true);
    }
  }, [operator, fetchStatus]);

  // Gifts of the selected scope in the popup. Every selection gets its own request (15 s timeout,
  // one automatic retry); an answer for an older selection is dropped (request id + abort), and the
  // loading state always ends (finally): loaded, or "Couldn't load gifts — Retry".
  // The item START would start (same rule as selectedItem below: the choice, else the first drawable)
  const pendingForSelection = getPendingForLevel(status, activeLevel);
  const previewItemForSelection =
    pendingForSelection.find((it) => getIdForLevelItem(it, activeLevel) === selectedScopeId) ||
    pendingForSelection.find(isDrawableItem) ||
    null;
  const previewIdForSelection = previewItemForSelection ? getIdForLevelItem(previewItemForSelection, activeLevel) : null;
  const previewZsmIdForSelection = getZsmIdForLevelItem(previewItemForSelection);
  const prizesKey = operator && showLocationPopup && previewIdForSelection
    ? `${activeLevel}|${previewIdForSelection}|${previewZsmIdForSelection || ''}`
    : '';
  const prizesRequestSeqRef = useRef<number>(0);
  useEffect(() => {
    const seq = ++prizesRequestSeqRef.current;
    if (!prizesKey || !previewIdForSelection) {
      setPrizesPreview({ key: '', state: 'ok', prizes: [], error: '' });
      return;
    }
    const isLatest = () => seq === prizesRequestSeqRef.current;
    const controllers: AbortController[] = [];
    const zsmParam = previewZsmIdForSelection ? `&zsmId=${previewZsmIdForSelection}` : '';
    const previewKey = parseDrawKey(previewIdForSelection);
    const subParam = previewKey.subDraw !== 'MAIN' ? `&subDraw=${encodeURIComponent(previewKey.subDraw)}` : '';
    const url = `/api/draw/prizes?drawLevel=${activeLevel}${zsmParam}&scopeId=${previewKey.scopeId}${subParam}`;
    setPrizesPreview({ key: prizesKey, state: 'loading', prizes: [], error: '' });

    const attempt = async (): Promise<any[]> => {
      const controller = new AbortController();
      controllers.push(controller);
      const timer = setTimeout(() => controller.abort(), SCOPE_REQUEST_TIMEOUT_MS);
      try {
        const token = getAuthToken();
        const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: controller.signal });
        const d = await res.json().catch(() => null);
        if (!res.ok || !d?.success || !Array.isArray(d.prizes)) {
          throw new Error(d?.message || `The server answered ${res.status}`);
        }
        return d.prizes;
      } finally {
        clearTimeout(timer);
      }
    };

    void (async () => {
      let lastError = '';
      try {
        for (let tryNo = 0; tryNo < 2; tryNo++) {
          if (!isLatest()) return;
          try {
            const prizes = await attempt();
            if (isLatest()) setPrizesPreview({ key: prizesKey, state: 'ok', prizes, error: '' });
            return;
          } catch (err: any) {
            lastError = err?.name === 'AbortError' ? 'The request timed out.' : err?.message || 'Network error.';
          }
        }
        if (isLatest()) setPrizesPreview({ key: prizesKey, state: 'error', prizes: [], error: lastError });
      } finally {
        // Never leave this selection "loading": anything unresolved here is an error the operator can retry
        if (isLatest()) {
          setPrizesPreview((prev) => (prev.key === prizesKey && prev.state === 'loading' ? { ...prev, state: 'error', error: lastError || 'Not loaded.' } : prev));
        }
      }
    })();

    return () => {
      // a newer selection (or closing the popup) abandons this one: its answer is never applied
      for (const c of controllers) c.abort();
    };
  }, [prizesKey, prizesReloadNonce]);

  // The gifts shown for the current selection (never another scope's gifts)
  const prizesForSelection = prizesPreview.key === prizesKey ? prizesPreview : { key: prizesKey, state: 'loading' as const, prizes: [], error: '' };
  const popupPrizesPreview: any[] = prizesForSelection.state === 'ok' ? prizesForSelection.prizes : [];
  const prizesLoading = Boolean(prizesKey) && prizesForSelection.state === 'loading';
  const prizesFailed = Boolean(prizesKey) && prizesForSelection.state === 'error';

  // Missing/insufficient ZSM allocation for the selected scope. The server refuses to start such a
  // draw anyway; this keeps START DRAW disabled while the error is on screen.
  const allocationError = useMemo(() => {
    const short = popupPrizesPreview.filter(
      (p: any) =>
        Boolean(p.missing_allocation) ||
        Number(p.remaining_quantity ?? p.available_quantity ?? 0) < Number(p.quantity || 1)
    );
    if (short.length === 0) return '';
    const list = short
      .map(
        (p: any) =>
          `${p.name} (need ${Number(p.quantity || 1)}, allocated ${Number(p.remaining_quantity ?? p.available_quantity ?? 0)})`
      )
      .join(', ');
    return `Missing/insufficient ${levelLabel('ZSM')} prize allocation for ${list}. Import approved allocations before starting.`;
  }, [popupPrizesPreview]);

  // Draw key accepted (DrawPasscodeScreen stored the 12 h operator token in sessionStorage)
  const handleDrawKeyVerified = (op: WorkflowOperator) => {
    setAccessNotice('');
    setStage('SELECTING_LOCATION');
    setShowLocationPopup(false);
    setOperator(op);
  };

  // "Lock": ends the draw-key session of this tab; the draw key is needed again (also for an admin).
  const handleExitDraw = () => {
    lockDrawScreen();
    setControllerOwner(null);
    setActiveRemoteDraw(null);
    setSpinStartedAtLocalMs(null);
    lastSpinKeyRef.current = '';
    pendingRemoteCompletedRef.current = null;
    stopTickAudio();
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    initialFetchDoneRef.current = false;
    drawExecutionLockRef.current = false;
    setOperator(null);
    setStage('SELECTING_LOCATION');
    setActiveScope(null);
    setActiveBatch(null);
    setPrizesList([]);
    setShowLocationPopup(false);
    setShowConfetti(false);
    setIsSpinning(false);
    setIsFinalizingDraw(false);
    setLoadingNext(false);
    statusRequestSeqRef.current++; // drop any status response still in flight
    setStatusRefreshing(false);
    setStatusRefreshFailed(false);
    nextPressedBatchIdRef.current = '';
  };

  // --- SYNC REMOTE DRAW ACROSS DEVICES VIA SOCKET.IO + SERVER TIME ---
  const clearToLocationList = useCallback((refreshStatus = true) => {
    stopTickAudio();
    setControllerOwner(null);
    setActiveRemoteDraw(null);
    setSpinStartedAtLocalMs(null);
    lastSpinKeyRef.current = '';
    pendingRemoteCompletedRef.current = null;
    drawExecutionLockRef.current = false;
    setIsSpinning(false);
    setIsFinalizingDraw(false);
    setShowConfetti(false);
    setActiveScope(null);
    setActiveBatch(null);
    setPrizesList([]);
    setWheelSegments(DEFAULT_SEGMENTS);
    setWinningIndex(0);
    setErrorMessage('');
    setStage('SELECTING_LOCATION');
    setShowLocationPopup(true);
    if (refreshStatus) {
      void fetchStatus(true, false, true);
    }
  }, [fetchStatus, setControllerOwner, stopTickAudio]);

  const applyRemoteCompleted = useCallback((data: any) => {
    if (!data) return;
    if (data.serverTime) updateClockOffset(data.serverTime);
    // This screen already left the winners screen of this batch with NEXT: never show it again
    if (isBatchAcknowledged(data.batchId)) {
      setActiveRemoteDraw((prev) => (prev && prev.batchId === data.batchId ? null : prev));
      return;
    }
    stopTickAudio();
    setIsSpinning(false);
    setIsFinalizingDraw(false);
    setSpinStartedAtLocalMs(null);
    pendingRemoteCompletedRef.current = null;

    const lvlRaw = String(data.drawLevel || activeScope?.drawLevel || activeLevel || 'BSM').toUpperCase();
    const resolvedLevel: DrawLevel = (['BSM', 'ASM', 'RSM', 'ZSM'].includes(lvlRaw) ? lvlRaw : 'BSM') as DrawLevel;
    const winners = Array.isArray(data.winners)
      ? data.winners
      : Array.isArray(data.revealedWinners)
        ? data.revealedWinners
        : [];
    const totalCount = Number(data.totalWinnersCount || winners.length || 0);
    const scopeName = data.scopeName || activeScope?.scopeName || 'Lucky Draw';
    const scopeId = Number(data.scopeId || activeScope?.scopeId || 0);

    setActiveRemoteDraw((prev) =>
      data.batchId
        ? {
          batchId: data.batchId,
          drawLevel: resolvedLevel,
          scopeId,
          scopeName,
          bsmName: data.bsmName || prev?.bsmName || null,
          isSpinning: false,
          isBatchCompleted: true
        }
        : null
    );

    if (data.batchId && data.batchId === controllerBatchIdRef.current && stageRef.current === 'WINNERS_SCREEN') {
      return;
    }

    if (scopeId) {
      setActiveLevel(resolvedLevel);
      setActiveScope({
        drawLevel: resolvedLevel,
        scopeId,
        scopeName,
        bsmName: data.bsmName || activeScope?.bsmName || null
      });
    }
    if (Array.isArray(data.wheelSegments) && data.wheelSegments.length > 0) {
      setWheelSegments(data.wheelSegments);
      setWinningIndex(typeof data.winningIndex === 'number' ? data.winningIndex : 0);
    }
    setActiveBatch({
      batchId: data.batchId || activeBatch?.batchId || '',
      totalWinnersCount: totalCount,
      revealedWinnersCount: totalCount,
      currentWinner: null,
      revealedWinners: winners,
      isCompleted: true
    });
    setShowLocationPopup(false);
    setShowConfetti(true);
    playWinnerCheer(data.batchId);
    setStage('WINNERS_SCREEN');
    void fetchStatus(false, false, true);
  }, [activeBatch?.batchId, activeLevel, activeScope, fetchStatus, playWinnerCheer, stopTickAudio, updateClockOffset]);

  const applyRemoteLiveState = useCallback((state: any) => {
    if (!state) {
      setActiveRemoteDraw(null);
      return;
    }
    if (state.serverTime) updateClockOffset(state.serverTime);
    // Stale snapshot of a batch this screen already acknowledged (NEXT): stay on the list
    if (isBatchAcknowledged(state.batchId)) {
      setActiveRemoteDraw(null);
      return;
    }

    const lvlRaw = String(state.drawLevel || 'BSM').toUpperCase();
    const resolvedLevel: DrawLevel = (['BSM', 'ASM', 'RSM', 'ZSM'].includes(lvlRaw) ? lvlRaw : 'BSM') as DrawLevel;
    const scopeId = Number(state.scopeId || 0);
    const scopeName = state.scopeName || 'Lucky Draw';
    const bsmName = state.bsmName || null;

    setActiveRemoteDraw(
      state.batchId
        ? {
          batchId: state.batchId,
          drawLevel: resolvedLevel,
          scopeId,
          scopeName,
          bsmName,
          isSpinning: Boolean(state.isSpinning),
          isBatchCompleted: Boolean(state.isBatchCompleted)
        }
        : null
    );

    // If this exact tab initiated the batch and already holds unmasked state, avoid overwriting it
    if (
      state.batchId &&
      state.batchId === controllerBatchIdRef.current &&
      (stageRef.current !== 'SELECTING_LOCATION' || isSpinningRef.current)
    ) {
      return;
    }

    if (state.isBatchCompleted) {
      applyRemoteCompleted(state);
      return;
    }

    setActiveLevel(resolvedLevel);
    setActiveScope({
      drawLevel: resolvedLevel,
      scopeId,
      scopeName,
      bsmName
    });
    if (Array.isArray(state.wheelSegments) && state.wheelSegments.length > 0) {
      setWheelSegments(state.wheelSegments);
      setWinningIndex(typeof state.winningIndex === 'number' ? state.winningIndex : 0);
    }
    const targetWinner = state.featuredWinner || state.currentWinner || null;
    const revealed = Array.isArray(state.revealedWinners) ? state.revealedWinners : [];
    setActiveBatch({
      batchId: state.batchId || '',
      totalWinnersCount: Number(state.totalWinnersCount || 0),
      revealedWinnersCount: Number(state.revealedCount || revealed.length || 0),
      currentWinner: targetWinner,
      revealedWinners: revealed,
      isCompleted: false
    });
    setShowLocationPopup(false);
    setShowConfetti(false);

    if (state.isSpinning) {
      const timing = computeSpinTiming({
        spinStartedAt: state.spinStartedAt,
        spinDurationMs: state.spinDurationMs,
        drawLevel: resolvedLevel,
        clockOffsetMs: clockOffsetRef.current
      });
      const spinKey = `${state.batchId || ''}:${timing.spinStartedAt ?? ''}`;
      setStage('WHEEL_READY');
      if (lastSpinKeyRef.current !== spinKey) {
        lastSpinKeyRef.current = spinKey;
        setSpinStartedAtLocalMs(timing.spinStartedAtLocalMs);
        setIsSpinning(true);
        if (!timing.hasLanded) {
          playSound('tick');
        }
      }
    } else {
      lastSpinKeyRef.current = '';
      setSpinStartedAtLocalMs(null);
      setIsSpinning(false);
      setIsFinalizingDraw(false);
      stopTickAudio();
      setStage('WHEEL_READY');
    }
  }, [applyRemoteCompleted, playSound, stopTickAudio, updateClockOffset]);

  // The live stage has no draw any more (its lock expired: DRAW_INTERRUPTED with the batch id; or there is
  // simply nothing there: NO_LIVE_DRAW / an empty live-state). The "draw in progress" lock is dropped,
  // and a screen that was only following that draw goes back to the list, where the scope shows
  // "Interrupted — resume". The tab that is driving the draw itself keeps going.
  const applyNoLiveDraw = (interruptedBatchId = '') => {
    setActiveRemoteDraw((prev) =>
      prev && !prev.isBatchCompleted && (!interruptedBatchId || prev.batchId === interruptedBatchId) ? null : prev
    );
    const following =
      Boolean(activeBatch) &&
      !activeBatch?.isCompleted &&
      stageRef.current === 'WHEEL_READY' &&
      (!interruptedBatchId || activeBatch?.batchId === interruptedBatchId);
    if (!following) {
      if (interruptedBatchId && stageRef.current === 'SELECTING_LOCATION') void fetchStatus(false, false, true);
      return;
    }
    const own = activeBatch?.batchId === controllerBatchIdRef.current;
    if (own && (!interruptedBatchId || isSpinningRef.current || drawExecutionLockRef.current)) return;
    clearToLocationList(true);
  };

  // Socket handlers read the latest callbacks / state from this ref, so the socket stays connected across
  // screen changes. (Reconnecting on every change re-pulled the live snapshot right after NEXT and put
  // the screen back on the winners of the batch it had just left.)
  const syncLatestRef = useRef<any>(null);
  syncLatestRef.current = {
    applyRemoteCompleted,
    applyRemoteLiveState,
    applyNoLiveDraw,
    clearToLocationList,
    playSound,
    stopTickAudio,
    activeScope,
    activeBatch,
  };

  useEffect(() => {
    if (!operator) return;
    const token = getAuthToken();
    if (!token) return;
    const latest = () => syncLatestRef.current;

    // Fetch current live broadcast snapshot and calibrate server clock offset via HTTP RTT
    const fetchStartedAt = Date.now();
    fetch('/api/draw/live-state', {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const rtt = Math.max(0, Date.now() - fetchStartedAt);
        if (data?.serverTime) {
          updateClockOffset(data.serverTime, rtt);
        }
        if (data?.success && data.liveState) {
          latest().applyRemoteLiveState(data.liveState);
        } else if (data?.success) {
          latest().applyNoLiveDraw();
        }
      })
      .catch(() => { });

    const s: Socket = io(window.location.origin, {
      auth: { token },
      reconnection: true,
      reconnectionAttempts: 25,
      reconnectionDelay: 1000
    });
    socketRef.current = s;
    s.on('connect_error', (err: any) => {
      const msg = String(err?.message || '');
      if (msg.includes('Token expired') || msg.includes('Invalid token') || msg.includes('Forbidden')) {
        clearDrawOperatorSession();
        setOperator(null);
        setErrorMessage('Draw access has expired or is invalid. Please re-enter the draw key.');
      }
    });
    s.emit('REQUEST_LIVE_STATE');

    s.on('SERVER_TIME', (data: any) => {
      updateClockOffset(data?.serverTime);
    });

    s.on('SYNC_LIVE_STATE', (data: any) => {
      latest().applyRemoteLiveState(data);
    });

    s.on('BATCH_DRAW_STARTED', (data: any) => {
      if (!data || isBatchAcknowledged(data.batchId)) return;
      if (data.serverTime) updateClockOffset(data.serverTime);
      const lvlRaw = String(data.drawLevel || 'BSM').toUpperCase();
      const resolvedLevel: DrawLevel = (['BSM', 'ASM', 'RSM', 'ZSM'].includes(lvlRaw) ? lvlRaw : 'BSM') as DrawLevel;
      const scopeName = data.scopeName || 'Lucky Draw';
      const scopeId = Number(data.scopeId || 0);

      setActiveRemoteDraw({
        batchId: data.batchId,
        drawLevel: resolvedLevel,
        scopeId,
        scopeName,
        bsmName: data.bsmName || null,
        isSpinning: false,
        isBatchCompleted: false
      });

      if (data.batchId && data.batchId === controllerBatchIdRef.current) {
        return;
      }
      // The draw this tab is starting itself (its own START answer is slow or lost): it is ours, so this
      // tab drives it (DRAW enabled), instead of showing it as another device's draw.
      const own = startSessionRef.current;
      const ownMatch = new RegExp(`^BATCH_${resolvedLevel}_${scopeId}_(?:([A-Z]+)_)?\\d+$`).exec(String(data.batchId || ''));
      const isOwnStart =
        !own.done &&
        own.level === resolvedLevel &&
        own.scopeId === scopeId &&
        Boolean(ownMatch) &&
        String(ownMatch?.[1] || 'MAIN') === String(own.subDraw || 'MAIN');

      lastSpinKeyRef.current = '';
      pendingRemoteCompletedRef.current = null;
      setSpinStartedAtLocalMs(null);
      latest().stopTickAudio();
      setIsSpinning(false);
      setIsFinalizingDraw(false);
      setShowConfetti(false);
      setShowLocationPopup(false);
      setActiveLevel(resolvedLevel);
      setActiveScope({
        drawLevel: resolvedLevel,
        scopeId,
        scopeName,
        bsmName: data.bsmName || null
      });
      setActiveBatch({
        batchId: data.batchId,
        totalWinnersCount: Number(data.totalWinnersCount || 0),
        revealedWinnersCount: Number(data.revealedCount || 0),
        currentWinner: data.currentWinner || null,
        revealedWinners: Array.isArray(data.revealedWinners) ? data.revealedWinners : [],
        isCompleted: false
      });
      if (Array.isArray(data.wheelSegments) && data.wheelSegments.length > 0) {
        setWheelSegments(data.wheelSegments);
        setWinningIndex(typeof data.winningIndex === 'number' ? data.winningIndex : 0);
      }
      if (isOwnStart) {
        setControllerOwner(data.batchId);
        setActiveScope({
          drawLevel: resolvedLevel,
          scopeId,
          subDraw: own.subDraw || 'MAIN',
          scopeName,
          bsmName: data.bsmName || null
        });
        setStartSlow(false);
      }
      setStage('WHEEL_READY');
    });

    s.on('BATCH_SPIN_TRIGGERED', (data: any) => {
      if (!data || isBatchAcknowledged(data.batchId)) return;
      if (data.serverTime) updateClockOffset(data.serverTime);
      const lvlRaw = String(data.drawLevel || 'BSM').toUpperCase();
      const resolvedLevel: DrawLevel = (['BSM', 'ASM', 'RSM', 'ZSM'].includes(lvlRaw) ? lvlRaw : 'BSM') as DrawLevel;
      const scopeName = data.scopeName || latest().activeScope?.scopeName || 'Lucky Draw';
      const scopeId = Number(data.scopeId || latest().activeScope?.scopeId || 0);

      setActiveRemoteDraw({
        batchId: data.batchId,
        drawLevel: resolvedLevel,
        scopeId,
        scopeName,
        bsmName: data.bsmName || latest().activeScope?.bsmName || null,
        isSpinning: true,
        isBatchCompleted: false
      });

      const timing = computeSpinTiming({
        spinStartedAt: data.spinStartedAt,
        spinDurationMs: data.spinDurationMs,
        drawLevel: resolvedLevel,
        clockOffsetMs: clockOffsetRef.current
      });
      const spinKey = `${data.batchId || ''}:${timing.spinStartedAt ?? ''}`;
      if (data.batchId && spinKey === lastSpinKeyRef.current) {
        return;
      }
      lastSpinKeyRef.current = spinKey;
      pendingRemoteCompletedRef.current = null;

      setActiveLevel(resolvedLevel);
      setActiveScope((prev) => ({
        drawLevel: resolvedLevel,
        scopeId: scopeId || prev?.scopeId || 0,
        scopeName: scopeName || prev?.scopeName || 'Lucky Draw',
        bsmName: data.bsmName || prev?.bsmName || null
      }));
      if (Array.isArray(data.wheelSegments) && data.wheelSegments.length > 0) {
        setWheelSegments(data.wheelSegments);
        setWinningIndex(typeof data.winningIndex === 'number' ? data.winningIndex : 0);
      }
      setActiveBatch((prev) => ({
        batchId: data.batchId || prev?.batchId || '',
        totalWinnersCount: Number(data.totalWinnersCount || prev?.totalWinnersCount || 0),
        revealedWinnersCount: prev?.revealedWinnersCount || 0,
        currentWinner: data.featuredWinner || prev?.currentWinner || null,
        revealedWinners: [],
        isCompleted: false
      }));
      setShowConfetti(false);
      setShowLocationPopup(false);
      setStage('WHEEL_READY');
      setSpinStartedAtLocalMs(timing.spinStartedAtLocalMs);
      setIsSpinning(true);
      if (!timing.hasLanded) {
        latest().playSound('tick');
      }
    });

    s.on('BATCH_DRAW_COMPLETED', (data: any) => {
      if (!data) return;
      if (data.batchId && data.batchId === controllerBatchIdRef.current) {
        setActiveRemoteDraw((prev) => (prev ? { ...prev, isSpinning: false, isBatchCompleted: true } : prev));
        return;
      }
      latest().applyRemoteCompleted(data);
    });

    s.on('CLEAR_LIVE_SCREEN', (data: any) => {
      const clearedBatchId = data?.batchId ? String(data.batchId) : '';
      if (clearedBatchId) {
        // The reveal of this batch is finished (NEXT on some device): no screen shows it again
        acknowledgeBatch(clearedBatchId);
        const dropRemote = () =>
          setActiveRemoteDraw((prev) => (prev && prev.batchId === clearedBatchId ? null : prev));
        // This tab pressed NEXT itself: it is already on the list and refreshing it
        if (nextPressedBatchIdRef.current === clearedBatchId && stageRef.current === 'SELECTING_LOCATION') {
          dropRemote();
          return;
        }
        // A different draw is open on this screen: the clear is not for it
        const openBatchId = latest().activeBatch?.batchId;
        if (openBatchId && openBatchId !== clearedBatchId && stageRef.current !== 'SELECTING_LOCATION') {
          dropRemote();
          return;
        }
      }
      latest().clearToLocationList(true);
    });

    s.on('BATCH_DRAW_REVERTED', () => {
      latest().clearToLocationList(true);
    });

    // The controlling device of a draw is gone (no heartbeat): unlock, the draw can be resumed
    s.on('DRAW_INTERRUPTED', (data: any) => {
      if (data?.serverTime) updateClockOffset(data.serverTime);
      latest().applyNoLiveDraw(data?.batchId ? String(data.batchId) : '');
    });
    s.on('NO_LIVE_DRAW', () => {
      latest().applyNoLiveDraw();
    });
    // After a network drop: ask again what is on the live stage (the lock may have expired meanwhile)
    s.io.on('reconnect', () => {
      s.emit('REQUEST_LIVE_STATE');
    });

    return () => {
      s.disconnect();
      socketRef.current = null;
    };
  }, [operator, updateClockOffset]);

  // --- SHARED SCOPE/LOCATION INITIALIZER FOR WHEEL-ONLY DRAW ---
  const initializeScopeDraw = async (
    targetLevel: DrawLevel,
    targetKey: string,
    workflowSnapshot?: WorkflowStatus | null,
    isRetry = false,
    /** Resume of an interrupted draw: spin to its saved winners as soon as the wheel is on screen */
    resume = false
  ) => {
    const { scopeId: targetScopeId, subDraw: targetSubDraw } = parseDrawKey(targetKey);
    if (!operator || !targetScopeId) {
      setErrorMessage('Please select a draw before pressing START.');
      return;
    }
    // A Retry runs while the slow attempt is still open; otherwise one START at a time
    if (!isRetry && (startBatchLockRef.current || startingBatch)) return;
    const attempt = ++startAttemptRef.current;
    if (!isRetry) {
      startSessionRef.current = { id: attempt, open: 0, done: false, level: targetLevel, scopeId: targetScopeId, subDraw: targetSubDraw };
    }
    const session = startSessionRef.current;
    session.open += 1;
    // This request may still change the screen: its START is not finished yet
    const stillWanted = () => startSessionRef.current === session && !session.done;
    lastStartRef.current = { level: targetLevel, key: targetKey, resume };
    const isLatest = () => startAttemptRef.current === attempt;
    startBatchLockRef.current = true;
    setStartingBatch(true);
    setStartingKind(drawKindLabel(targetLevel, targetSubDraw));
    setStartSlow(false);
    setErrorMessage('');
    drawExecutionLockRef.current = false;
    // No answer after 30 s: offer Retry. Retry asks the server again for this scope's batch: the server
    // returns the draw already created (IN_PROGRESS) under a per-scope lock, so nothing is created twice.
    const slowTimer = window.setTimeout(() => {
      if (isLatest() && stillWanted()) setStartSlow(true);
    }, START_SLOW_AFTER_MS);

    try {
      // Client-side progression guard (backed up by backend assertLevelUnlocked)
      const wfCheck = workflowSnapshot || status;
      if (wfCheck && isLevelOrderOn(wfCheck)) {
        // Campaign-wide rule (every ZSM, only with DRAW_ENFORCE_LEVEL_ORDER); the reason text comes from the server
        if (targetLevel === 'ASM' && !wfCheck.bsm.isCompleted) {
          throw new Error(`Progression Blocked: ${wfCheck.asm.lockReason || `complete every ${levelLabel('BSM')} location of all ${levelPluralLabel('ZSM')} first.`}`);
        }
        if (targetLevel === 'RSM' && (!wfCheck.bsm.isCompleted || !wfCheck.asm.isCompleted)) {
          throw new Error(`Progression Blocked: ${wfCheck.rsm.lockReason || `complete every ${levelLabel('ASM')} scope of all ${levelPluralLabel('ZSM')} first.`}`);
        }
        if (
          targetLevel === 'ZSM' &&
          (!wfCheck.bsm.isCompleted || !wfCheck.asm.isCompleted || !wfCheck.rsm.isCompleted)
        ) {
          throw new Error(`Progression Blocked: ${wfCheck.zsm.lockReason || `complete every ${levelLabel('RSM')} scope of all ${levelPluralLabel('ZSM')} first.`}`);
        }
      }

      const token = getAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      };
      const wf = workflowSnapshot || status;

      // Resolve display metadata for selected scope
      const pendingAtLevel = getPendingForLevel(wf, targetLevel);
      const matchedItem = pendingAtLevel.find((it) => getIdForLevelItem(it, targetLevel) === targetKey);
      if (matchedItem?.is_locked) {
        throw new Error(matchedItem.lock_reason || 'This draw is locked.');
      }
      // The scope's own ZSM (campaign-wide list); the server resolves it from the scope when absent
      const zsmId = getZsmIdForLevelItem(matchedItem);
      const zsmParam = zsmId ? `&zsmId=${zsmId}` : '';
      const scopeName = matchedItem ? getNameForLevelItem(matchedItem, targetLevel) : `Scope #${targetScopeId}`;
      const bsmName = targetLevel === 'BSM' ? matchedItem?.bsm_name || null : null;

      // 1 + 2 together: the allocated prizes of this draw (wheel labels, Thar detection) and the
      // draw batch itself (created, or the IN_PROGRESS one recovered). Neither waits for the other.
      const prizesPromise = fetch(
        `/api/draw/prizes?drawLevel=${targetLevel}${zsmParam}&scopeId=${targetScopeId}${targetSubDraw !== 'MAIN' ? `&subDraw=${encodeURIComponent(targetSubDraw)}` : ''}`,
        { headers }
      )
        .then((r) => r.json())
        .catch(() => null);
      const batchRes = await fetch('/api/draw/batch/create', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          drawLevel: targetLevel,
          ...(zsmId ? { zsmId } : {}),
          scopeId: targetScopeId,
          ...(targetSubDraw !== 'MAIN' ? { subDraw: targetSubDraw } : {}),
          scopeName,
          bsmName
        })
      });
      const batchData = await batchRes.json();
      if (!stillWanted()) return; // another request of this START already answered
      if (isDrawsLockedResponse(batchRes.status, batchData)) refreshDrawsLocked();
      if (!batchRes.ok || !batchData.success) {
        throw new Error(batchData.message || `Could not prepare the ${drawKindLabel(targetLevel, targetSubDraw)} draw.`);
      }
      const prizesData = await prizesPromise;
      if (!stillWanted()) return;
      session.done = true;
      if (prizesData?.success && Array.isArray(prizesData.prizes)) {
        setPrizesList(prizesData.prizes);
      } else {
        setPrizesList([]);
      }

      const revealed = Array.isArray(batchData.revealed_winners) ? batchData.revealed_winners : [];
      const totalWinners = Number(batchData.total_winners_count || 0);
      const revealedCount = Number(batchData.revealed_winners_count || revealed.length || 0);
      const isDone = totalWinners > 0 && revealedCount >= totalWinners && !batchData.current_winner;

      setControllerOwner(batchData.batch_id);
      lastSpinKeyRef.current = '';
      pendingRemoteCompletedRef.current = null;
      setSpinStartedAtLocalMs(null);
      stopTickAudio();
      setActiveLevel(targetLevel);
      setSelectedScopeId(targetKey);
      setActiveScope({
        drawLevel: targetLevel,
        scopeId: targetScopeId,
        subDraw: targetSubDraw,
        scopeName,
        bsmName
      });
      setActiveBatch({
        batchId: batchData.batch_id,
        totalWinnersCount: totalWinners,
        revealedWinnersCount: revealedCount,
        currentWinner: batchData.current_winner || null,
        revealedWinners: revealed,
        isCompleted: isDone
      });
      if (Array.isArray(batchData.wheel_segments) && batchData.wheel_segments.length > 0) {
        setWheelSegments(batchData.wheel_segments);
        setWinningIndex(batchData.winning_index ?? 0);
      } else {
        setWheelSegments(DEFAULT_SEGMENTS);
        setWinningIndex(0);
      }
      setShowConfetti(false);
      setShowLocationPopup(false);
      resumeSpinBatchRef.current = resume && !isDone ? String(batchData.batch_id) : null;
      resumeSpinTriesRef.current = 0;
      if (resumeSpinBatchRef.current) setResumeArmed((n) => n + 1);
      setStage(isDone ? 'WINNERS_SCREEN' : 'WHEEL_READY');
    } catch (err: any) {
      // Another request of this START is still open (e.g. the slow first one): wait for it instead
      if (!stillWanted() || session.open > 1) return;
      session.done = true;
      setErrorMessage(err?.message || `Could not prepare the ${drawKindLabel(targetLevel, targetSubDraw)} draw.`);
      if (String(err?.message || '').includes('Progression Blocked')) {
        await fetchStatus(true, true);
      }
    } finally {
      window.clearTimeout(slowTimer);
      session.open -= 1;
      if (startSessionRef.current === session && (session.done || session.open === 0)) {
        session.done = true;
        startBatchLockRef.current = false;
        setStartingBatch(false);
        setStartSlow(false);
      }
    }
  };

  // "Taking longer than usual — Retry": ask the server again for the same draw (recovers, never duplicates)
  const handleRetryStart = () => {
    const last = lastStartRef.current;
    if (!last) return;
    void initializeScopeDraw(last.level, last.key, null, true, Boolean(last.resume));
  };

  // --- START SELECTED LOCATION / SCOPE FROM POPUP ---
  const handleStartSelectedDraw = async () => {
    // Exactly the item named on the button (never a stale id of another level)
    const targetId = selectedItem ? getIdForLevelItem(selectedItem, activeLevel) : null;
    if (!targetId) {
      setErrorMessage('Please select a draw before pressing START.');
      return;
    }
    // An interrupted draw (IN_PROGRESS, its controlling device gone) is resumed: the server returns the
    // same batch with its saved winners (never a new draw), and the wheel spins to them.
    const item = getPendingForLevel(status, activeLevel).find((it) => getIdForLevelItem(it, activeLevel) === targetId);
    await initializeScopeDraw(activeLevel, targetId, null, false, isInterruptedItem(item, liveBatchId));
  };

  // --- ONE-CLICK DRAW: SPIN WHEEL & PREPARE TO DECLARE ALL ALLOCATED GIFTS ---
  const handleClickDraw = async () => {
    const isFollower = Boolean(activeBatch?.batchId && activeBatch.batchId !== controllerBatchIdRef.current);
    if (
      !activeBatch ||
      !activeScope ||
      isFollower ||
      isSpinning ||
      actionLoading ||
      isFinalizingDraw ||
      activeBatch.isCompleted ||
      drawExecutionLockRef.current
    ) {
      return;
    }

    drawExecutionLockRef.current = true;
    setActionLoading(true);
    setErrorMessage('');
    setShowConfetti(false);

    try {
      const token = getAuthToken();
      const targetWinner = activeBatch.currentWinner;

      const reqStart = Date.now();
      const spinRes = await fetch('/api/draw/batch/spin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          batchId: activeBatch.batchId,
          scopeName: activeScope.scopeName,
          scopeId: activeScope.scopeId,
          totalWinnersCount: activeBatch.totalWinnersCount,
          wheelSegments,
          winningIndex,
          featuredWinner: targetWinner,
          drawLevel: activeScope.drawLevel
        })
      });
      const rtt = Math.max(0, Date.now() - reqStart);
      const spinData = await spinRes.json().catch(() => ({}));
      if (!spinRes.ok || !spinData?.success) {
        throw new Error(spinData?.message || 'Failed to trigger spin wheel.');
      }

      if (spinData.serverTime) {
        updateClockOffset(spinData.serverTime, rtt);
      }
      const timing = computeSpinTiming({
        spinStartedAt: spinData.spinStartedAt,
        spinDurationMs: spinData.spinDurationMs,
        drawLevel: activeScope.drawLevel,
        clockOffsetMs: clockOffsetRef.current
      });
      lastSpinKeyRef.current = `${activeBatch.batchId}:${timing.spinStartedAt ?? ''}`;
      setSpinStartedAtLocalMs(timing.spinStartedAtLocalMs);
      setIsSpinning(true);
      playSound('tick');
    } catch (err: any) {
      drawExecutionLockRef.current = false;
      setErrorMessage(err.message || 'Failed to start spin wheel.');
    } finally {
      setActionLoading(false);
    }
  };

  handleClickDrawRef.current = handleClickDraw;

  // Resume draw: once the resumed batch's wheel is on screen (this tab controls it), spin it
  const openBatchId = activeBatch?.batchId || '';
  const openBatchCompleted = Boolean(activeBatch?.isCompleted);
  useEffect(() => {
    if (!openBatchId || resumeSpinBatchRef.current !== openBatchId) return;
    if (isSpinning || openBatchCompleted) {
      resumeSpinBatchRef.current = null; // it is spinning (or already done): nothing left to start
      return;
    }
    // wait until the wheel is ready and the start request has fully settled (DRAW ignores clicks before that)
    if (stage !== 'WHEEL_READY' || controllerBatchId !== openBatchId || actionLoading || isFinalizingDraw) return;
    const timer = window.setTimeout(() => {
      if (resumeSpinBatchRef.current !== openBatchId) return;
      resumeSpinTriesRef.current += 1;
      if (resumeSpinTriesRef.current > 3) {
        resumeSpinBatchRef.current = null; // the spin request keeps failing: leave the DRAW button to the operator
        return;
      }
      handleClickDrawRef.current();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [openBatchId, openBatchCompleted, stage, controllerBatchId, isSpinning, actionLoading, isFinalizingDraw, resumeArmed]);

  // Heartbeat while this tab controls an unfinished draw. When it stops (crash, closed browser, lost
  // network) the server releases the "draw in progress" lock after 20 s and the draw can be resumed.
  const hasOperator = Boolean(operator);
  useEffect(() => {
    if (!hasOperator || !openBatchId || openBatchCompleted || controllerBatchId !== openBatchId || stage !== 'WHEEL_READY') return;
    const beat = () => {
      const token = getAuthToken();
      fetch('/api/draw/batch/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ batchId: openBatchId })
      }).catch(() => { });
    };
    beat();
    const timer = window.setInterval(beat, DRAW_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [hasOperator, openBatchId, openBatchCompleted, controllerBatchId, stage]);

  // --- WHEEL STOPPED -> DECLARE ALL REMAINING GIFTS & TRANSITION TO WINNERS SCREEN ---
  const handleSpinEnd = async () => {
    stopTickAudio();
    setIsSpinning(false);
    if (!activeBatch || !activeScope) {
      drawExecutionLockRef.current = false;
      return;
    }

    // Follower devices wait for controller's BATCH_DRAW_COMPLETED rather than calling complete-all
    if (activeBatch.batchId !== controllerBatchIdRef.current) {
      if (pendingRemoteCompletedRef.current) {
        applyRemoteCompleted(pendingRemoteCompletedRef.current);
      } else {
        setIsFinalizingDraw(true);
      }
      return;
    }

    setIsFinalizingDraw(true);
    try {
      const token = getAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      };

      const res = await fetch('/api/draw/batch/complete-all', {
        method: 'POST',
        headers,
        body: JSON.stringify({ batchId: activeBatch.batchId })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Could not declare the winners of this draw.');
      }

      const allDeclaredWinners = Array.isArray(data.revealed_winners) ? data.revealed_winners : [];
      const totalCount = Number(data.total_winners_count || allDeclaredWinners.length || activeBatch.totalWinnersCount);
      const featuredWinner = allDeclaredWinners[0] || activeBatch.currentWinner || null;

      setActiveBatch({
        ...activeBatch,
        totalWinnersCount: totalCount,
        revealedWinnersCount: Number(data.revealed_winners_count || allDeclaredWinners.length || totalCount),
        revealedWinners: allDeclaredWinners,
        currentWinner: null,
        isCompleted: true
      });

      // Broadcast batch completion to Socket.IO / live audience channel
      await fetch('/api/draw/batch/completed', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          batchId: activeBatch.batchId,
          scopeName: activeScope.scopeName,
          scopeId: activeScope.scopeId,
          totalWinnersCount: totalCount,
          winners: allDeclaredWinners,
          featuredWinner,
          wheelSegments,
          winningIndex
        })
      });

      await fetchStatus(false);

      setShowConfetti(true);
      playWinnerCheer(activeBatch.batchId);
      setStage('WINNERS_SCREEN');
    } catch (err: any) {
      drawExecutionLockRef.current = false;
      setErrorMessage(err.message || 'Error declaring batch winners.');
    } finally {
      setIsFinalizingDraw(false);
    }
  };

  // --- NEXT BUTTON FROM FULL-SCREEN WINNERS PAGE ---
  // Never waits on the network: the list is on screen at once and refreshed in the background.
  const handleNextAfterWinners = () => {
    if (loadingNext) return;
    const drawnLevel = activeLevel;
    const drawnScopeId = getActiveScopeKey(activeScope);
    const leftBatchId = activeBatch?.batchId || '';

    // Remember the batch first: no replayed / late live-state or socket event may bring its winners back,
    // on this tab, after a reload, or in another window of this browser.
    if (leftBatchId) {
      acknowledgeBatch(leftBatchId);
      nextPressedBatchIdRef.current = leftBatchId;
    }

    stopTickAudio();
    setControllerOwner(null);
    setActiveRemoteDraw(null);
    setSpinStartedAtLocalMs(null);
    lastSpinKeyRef.current = '';
    pendingRemoteCompletedRef.current = null;

    // Tell the server the reveal is finished (controller or synced device): it clears the live snapshot and
    // emits CLEAR_LIVE_SCREEN, so every synced device and /live-screen go back to the list as well.
    // (The old call to /api/draw/clear was refused for draw-key operator tokens, so the snapshot stayed
    // "winners showing" and every reconnect / reload put the winners screen back.)
    if (leftBatchId) {
      const token = getAuthToken();
      fetch('/api/draw/batch/reveal-finished', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ batchId: leftBatchId })
      }).catch(() => { });
    }

    // 1-4. Immediately hide winners screen, unmount wheel & DRAW button, and clear stale location state
    setErrorMessage('');
    setStage('SELECTING_LOCATION');
    setShowLocationPopup(false);
    setShowConfetti(false);
    setActiveScope(null);
    setActiveBatch(null);
    setPrizesList([]);
    setWheelSegments(DEFAULT_SEGMENTS);
    setWinningIndex(0);
    drawExecutionLockRef.current = false;

    // 5. Show the list the screen already has straight away, with the just-drawn scope marked Completed,
    //    and refresh it from the server in the background (START DRAW waits for the refreshed list).
    if (status && drawnScopeId) {
      const local = markScopeCompletedLocally(status, drawnLevel, drawnScopeId);
      setStatus(local);
      setSelectedScopeId(firstDrawableId(local, drawnLevel));
      setStatusRefreshing(true);
      setShowLocationPopup(true);
      void fetchStatus(true, false, true);
      return;
    }

    // No list on screen yet: open the popup now (it shows its own loader) and load the list
    setShowLocationPopup(true);
    void fetchStatus(true);
  };

  // --- THANK YOU: every draw of the campaign is completed (or the admin preview ?preview=thankyou) ---
  // Admin only: without an admin login /admin/draws?preview=thankyou is just the draw-key screen
  const previewThankYou = typeof window !== 'undefined' && isThankYouPreview(window.location.search) && Boolean(getAdminSessionToken());
  const thankYouActions = (
    <>
      {/* Admin pages only for a logged-in admin: never in draw-key (operator) mode */}
      {getAdminSessionToken() && (
        <a href="/admin/winners" className="dl-thankyou-link" data-testid="thank-you-view-winners">
          <Trophy className="w-4 h-4" />
          <span>View winners</span>
        </a>
      )}
      <button
        type="button"
        onClick={handleSoundIcon}
        className="dl-icon-btn cursor-pointer relative"
        data-sound-toggle=""
        data-audio-blocked={audioBlocked ? 'true' : undefined}
        title={audioBlocked ? 'Sound is blocked by the browser: click to enable' : isMuted ? 'Unmute Sound' : 'Mute Sound'}
      >
        {isMuted ? <VolumeX className="w-5 h-5" style={{ color: 'var(--dl-danger)' }} /> : <Volume2 className="w-5 h-5" style={{ color: 'var(--dl-gold-300)' }} />}
        {audioBlocked && <SoundBlockedDot />}
      </button>
      <button
        type="button"
        onClick={toggleFullscreen}
        className="dl-icon-btn cursor-pointer"
        title={isFullscreen ? 'Exit full screen' : 'Full screen'}
        aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
      >
        {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
      </button>
      <button
        type="button"
        onClick={() => (operator && !previewThankYou ? handleExitDraw() : window.location.assign('/admin/draws'))}
        className="dl-icon-btn cursor-pointer"
        title={previewThankYou ? 'Close preview' : 'Lock Draw Screen'}
      >
        <LogOut className="w-5 h-5" />
      </button>
    </>
  );
  // Display order only (prize order, then reveal order); WINNER # follows it.
  // Every hook stays ABOVE the early returns below (thank-you preview, draw-key screen): a hook after
  // them changed the hook count at draw-key login and crashed the page (React error #310).
  const winnersList: any[] = useMemo(() => sortWinnersForDisplay(activeBatch?.revealedWinners || []), [activeBatch?.revealedWinners]);
  const winnersAutoScrollContentKey =
    stage === 'WINNERS_SCREEN' && activeBatch?.isCompleted && winnersList.length > 0
      ? `${activeBatch.batchId || 'winners'}:${winnersList.length}:${winnersList[0]?.coupon_id || ''}:${winnersList[winnersList.length - 1]?.coupon_id || ''}`
      : '';
  useAutoScrollAnnouncement(winnersScrollRef, {
    enabled:
      !previewThankYou &&
      stage === 'WINNERS_SCREEN' &&
      Boolean(activeBatch?.isCompleted) &&
      winnersList.length > 0 &&
      !revealMode &&
      !showLocationPopup,
    contentKey: winnersAutoScrollContentKey,
  });

  if (previewThankYou) {
    return (
      <div className="dl-stage fixed inset-0" data-level="ZSM">
        <ThankYouScreen soundOn={!isMuted} actions={thankYouActions} />
      </div>
    );
  }
  // Shown on the list screen only (never over a draw or a reveal); a revert brings the list back.
  const showThankYou = operatorShowsThankYou({
    allLevelsCompleted: status?.allLevelsCompleted,
    stage,
    hasActiveBatch: Boolean(activeBatch),
    hasRemoteDraw: Boolean(activeRemoteDraw),
  });

  // --- RENDER 1: SIMPLE ACCESS SCREEN ONLY (START123) ---
  if (!operator) {
    return <DrawPasscodeScreen onVerified={handleDrawKeyVerified} notice={accessNotice} />;
  }

  // Pending & dropdown items for active level (BSM shows all eligible locations including completed)
  const pendingItems: any[] = getPendingForLevel(status, activeLevel);
  // Every level: drawable first (Diamond: the 116-prize draws), then locked (Thar), then completed
  const dropdownItems: any[] = sortDrawItems<any>(
    activeLevel === 'BSM'
      ? (status?.bsm?.eligibleLocations && status.bsm.eligibleLocations.length > 0
        ? status.bsm.eligibleLocations
        : [...(status?.bsm?.pendingLocations || []), ...(status?.bsm?.completedLocations || [])])
      : // Gold / Platinum / Diamond: like Silver, every pending and completed draw of both Diamonds
      ((activeLevel === 'ASM' ? status?.asm?.scopes : activeLevel === 'RSM' ? status?.rsm?.scopes : status?.zsm?.scopes) || [])
        .filter((s: any) => s.is_eligible || s.is_completed)
  );
  // The operator's choice, else the first drawable item (never falls back to a locked one)
  const selectedItem =
    pendingItems.find((item) => getIdForLevelItem(item, activeLevel) === selectedScopeId) ||
    pendingItems.find(isDrawableItem) ||
    null;
  const selectedIsLocked = Boolean(selectedItem && !isDrawableItem(selectedItem));
  // Started earlier, never finished, and no device controls it now: offered as "Resume draw"
  const selectedIsInterrupted = isInterruptedItem(selectedItem, liveBatchId);
  // The selected scope already has its batch (IN_PROGRESS): START resumes it and only reveals the saved
  // winners. Its prizes were taken from stock when it was created, so no stock/allocation check applies.
  const selectedIsResume = selectedIsInterrupted || Boolean(selectedItem?.active_batch && !selectedItem?.is_completed);
  const newDrawAllocationError = selectedIsResume ? '' : allocationError;

  const isCurrentLevelCompleted =
    (activeLevel === 'BSM' && status?.bsm.isCompleted) ||
    (activeLevel === 'ASM' && status?.asm.isCompleted) ||
    (activeLevel === 'RSM' && status?.rsm.isCompleted) ||
    (activeLevel === 'ZSM' && status?.zsm.isCompleted);

  const nextSequentialLevel: DrawLevel | null =
    activeLevel === 'BSM' ? 'ASM' : activeLevel === 'ASM' ? 'RSM' : activeLevel === 'RSM' ? 'ZSM' : null;

  const totalDeclared = activeBatch?.revealedWinnersCount || winnersList.length;
  const totalAllocated = activeBatch?.totalWinnersCount || winnersList.length;

  const isFollowerBatch = Boolean(activeBatch?.batchId && activeBatch.batchId !== controllerBatchId);
  const isRemoteDrawRunning = Boolean(
    activeRemoteDraw && activeRemoteDraw.batchId !== controllerBatchId && !activeRemoteDraw.isBatchCompleted
  );

  // START is disabled ONLY for one of these reasons, and the reason is always shown under it.
  // (A failed gifts load is not one: the panel offers Retry and the server checks everything on START.)
  const startBlockReason: string = !selectedItem || selectedIsLocked
    ? ''
    : isRemoteDrawRunning
      ? `Draw in progress — ${activeRemoteDraw?.scopeName || 'another draw'}`
      : drawsLocked && !selectedIsResume
        ? DRAWS_LOCKED_UI_MESSAGE
      : selectedItem?.is_completed && !selectedItem?.active_batch
        ? 'Already drawn.'
        : statusRefreshing
          ? 'Refreshing the list…'
          : prizesLoading
            ? 'Loading gifts…'
            : newDrawAllocationError
              ? 'Prize allocation missing (see above).'
              : '';

  // Deterministic responsive grid modifier class (1 col mobile, 2 cols @768px+, 3 cols @1280px+)
  // Separate Diamond draw (Thar): ONE big featured winner card instead of the grid
  const isFeaturedWinnerDraw =
    (activeScope?.drawLevel || activeLevel) === 'ZSM' &&
    ((activeScope?.subDraw && activeScope.subDraw !== 'MAIN') || winnersList.length === 1);
  const winnerGridClass = isFeaturedWinnerDraw
    ? 'winners-card-grid winners-card-grid--single winners-card-grid--featured'
    : winnersList.length <= 1
      ? 'winners-card-grid winners-card-grid--single'
      : winnersList.length === 2
        ? 'winners-card-grid winners-card-grid--two'
        : winnersList.length === 3
          ? 'winners-card-grid winners-card-grid--three'
          : 'winners-card-grid';

  // DRAW button of the wheel screen: under the wheel, or beside it on short wide screens (layout only).
  const drawButtonBlock = (
    <>
      {/* Single Centered DRAW Action Button.
          While the wheel spins the button is hidden (no "drawing" label, no replacement) but keeps
          its space, so the wheel and countdown stay centred. handleClickDraw keeps its own guards. */}
      <div className="flex flex-col items-center justify-center shrink-0">
        {isFollowerBatch ? (
          <button
            id="wheel-draw-button-remote"
            type="button"
            disabled
            aria-hidden={isWheelSpinPhase}
            tabIndex={-1}
            style={{ fontSize: 'var(--dl-fs-xl)', minWidth: 300 }}
            className={`dl-btn-gold px-16 py-4 flex items-center justify-center gap-3 opacity-50 cursor-not-allowed${isWheelSpinPhase ? ' invisible pointer-events-none' : ''}`}
          >
            <Play className="w-7 h-7" style={{ fill: 'currentColor' }} />
            <span>DRAW</span>
          </button>
        ) : (
          <button
            id="wheel-draw-button"
            type="button"
            onClick={handleClickDraw}
            disabled={isSpinning || actionLoading || isFinalizingDraw}
            aria-hidden={isWheelSpinPhase}
            tabIndex={isWheelSpinPhase ? -1 : undefined}
            style={{ fontSize: 'var(--dl-fs-xl)', minWidth: 300 }}
            className={`dl-btn-gold px-16 py-4 cursor-pointer flex items-center justify-center gap-3${isWheelSpinPhase ? ' invisible pointer-events-none' : ''}`}
          >
            {isFinalizingDraw ? (
              <>
                <RotateCw className="w-7 h-7 animate-spin" />
                <span>DECLARING ALL WINNERS...</span>
              </>
            ) : (
              <>
                <Play className="w-7 h-7" style={{ fill: 'currentColor' }} />
                <span>DRAW</span>
              </>
            )}
          </button>
        )}
      </div>
    </>
  );

  // Sound / full screen / lock: in the top bar, and in the reveal's transparent header
  const headerIconButtons = (
    <>
      <button
        type="button"
        onClick={handleSoundIcon}
        className="dl-icon-btn cursor-pointer relative"
        data-sound-toggle=""
        data-audio-blocked={audioBlocked ? 'true' : undefined}
        title={audioBlocked ? 'Sound is blocked by the browser: click to enable' : isMuted ? 'Unmute Sound' : 'Mute Sound'}
      >
        {isMuted ? <VolumeX className="w-5 h-5" style={{ color: 'var(--dl-danger)' }} /> : <Volume2 className="w-5 h-5" style={{ color: 'var(--dl-gold-300)' }} />}
        {audioBlocked && <SoundBlockedDot />}
      </button>
      <button
        type="button"
        id="draw-fullscreen-toggle"
        onClick={toggleFullscreen}
        className="dl-icon-btn cursor-pointer"
        title={isFullscreen ? 'Exit full screen' : 'Full screen'}
        aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
      >
        {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
      </button>
      <button
        type="button"
        onClick={handleExitDraw}
        className="dl-icon-btn cursor-pointer"
        title="Lock Draw Screen"
      >
        <LogOut className="w-5 h-5" />
      </button>
    </>
  );

  // --- RENDER 2: DEDICATED FULL-SCREEN DRAW INTERFACE (WHEEL-ONLY OR FULL-SCREEN WINNERS) ---
  return (
    <div
      className="dl-stage dl-stage-bg dl-screen-grid fixed inset-0 w-full text-white overflow-hidden select-none"
      data-level={activeScope?.drawLevel || activeLevel}
    >
      {/* the broadcast reveal has its own subtle gold burst */}
      {showConfetti && !revealMode && <Confetti />}

      {/* Prize video behind the winners (hidden while it preloads during the spin) */}
      <PrizeVideoBackdrop
        src={prizeVideoSrc}
        active={prizeVideoActive}
        muted={isMuted || !prizeVideoHasSound(prizeVideoSrc)}
        audioUnlockKey={videoAudioUnlockKey}
        onAudioBlocked={() => setAudioBlocked(true)}
        onAudioUnlocked={() => setAudioBlocked(false)}
        className="absolute inset-0 -z-10"
        dim={0.4}
        variant={revealMode ? 'hero' : 'dim'}
        onFailed={setFailedVideoSrc}
      />

      {/* Minimal Uncluttered Top Bar (the broadcast reveal has its own transparent header) */}
      {!revealMode && (
        <header className="dl-topbar h-16 shrink-0 px-3 sm:px-5 lg:px-10 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <span className="dl-badge dl-badge-accent shrink-0">
              {levelLabel(activeLevel, 'upper')}<span className="hidden sm:inline">&nbsp;LEVEL</span>
            </span>

            {stage === 'WHEEL_READY' && activeScope && (
              <div className="hidden sm:flex items-center gap-2 min-w-0" style={{ color: 'var(--dl-text-hi)' }}>
                <MapPin className="w-5 h-5 shrink-0" style={{ color: 'var(--dl-gold-300)' }} />
                <span className="dl-display truncate" style={{ fontSize: 'var(--dl-fs-md)', fontWeight: 800 }} title={activeScope.scopeName}>
                  {activeScope.scopeName}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {!isSpinning && !isFinalizingDraw && stage === 'WHEEL_READY' && !isFollowerBatch && !isRemoteDrawRunning && (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage('');
                  setShowLocationPopup(true);
                }}
                className="dl-badge dl-badge-outline cursor-pointer h-10"
                title={activeLevel === 'BSM' ? 'Locations' : `${levelLabel(activeLevel)} Scopes`}
                aria-label={activeLevel === 'BSM' ? 'Locations' : `${levelLabel(activeLevel)} Scopes`}
              >
                <MapPin className="w-4 h-4" />
                <span className="hidden sm:inline">{activeLevel === 'BSM' ? 'Locations' : `${levelLabel(activeLevel)} Scopes`}</span>
              </button>
            )}
            {headerIconButtons}
          </div>
        </header>
      )}

      {/* Error Bar if any */}
      {errorMessage && (
        <div className="mx-6 mt-3 p-3 bg-red-950/85 border border-red-500/50 rounded-xl text-red-200 text-xs sm:text-sm flex items-center justify-between shrink-0 z-30">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button type="button" onClick={() => setErrorMessage('')} className="text-red-300 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* VIEW A0: ONE WINNER WITH A PRIZE VIDEO: BROADCAST REVEAL OVER THE VIDEO */}
      {stage === 'WINNERS_SCREEN' && activeBatch?.isCompleted && revealMode && winnersVideo ? (
        <div id="fullscreen-winners-page" className="absolute inset-0" data-reveal="broadcast" data-prize-video={winnersVideo.src}>
          <PrizeVideoReveal
            className="absolute inset-0"
            levelText={`${levelLabel((activeScope?.drawLevel || activeLevel), 'upper')}${prizeRevealLabel(winnersVideo.winner.prize_name, winnersVideo.winner.prize_id) === 'GRAND PRIZE WINNER' ? ' · GRAND PRIZE' : ''
              }`}
            scopeText={revealScopeText(activeScope?.scopeName) || activeScope?.bsmName || null}
            hierarchyText={revealHierarchyText(winnersVideo.winner as any, activeScope?.drawLevel || activeLevel) || null}
            label={prizeRevealLabel(winnersVideo.winner.prize_name, winnersVideo.winner.prize_id)}
            customerName={winnersVideo.winner.customer_name || 'Dhanlakshmi Customer'}
            loanNumber={getWinnerLoanNumber(winnersVideo.winner) || null}
            couponCode={winnersVideo.winner.coupon_id || null}
            shopName={winnersVideo.winner.shop_name || null}
            locationName={(winnersVideo.winner as any).reveal_location_name || null}
            headerRight={headerIconButtons}
            action={
              <button
                id="winners-next-button"
                type="button"
                onClick={handleNextAfterWinners}
                disabled={loadingNext}
                className="dl-reveal-next"
              >
                {loadingNext ? (
                  <>
                    <RotateCw className="w-5 h-5 animate-spin" />
                    <span>LOADING…</span>
                  </>
                ) : (
                  <>
                    <span>NEXT</span>
                    <ArrowRight className="w-5 h-5" />
                  </>
                )}
              </button>
            }
          />
        </div>
      ) : /* VIEW A: SEPARATE FULL-SCREEN WINNERS DECLARED PAGE (WHEEL HIDDEN) */
        stage === 'WINNERS_SCREEN' && activeBatch?.isCompleted ? (
          <div
            id="fullscreen-winners-page"
            className={`dl-screen-content min-h-0 flex flex-col${prizeVideoActive ? ' dl-winners-on-video' : ''}`}
            data-prize-video={prizeVideoActive ? winnersVideo?.src : undefined}
          >
            {/* Celebration Header */}
            <div className="shrink-0 px-6 lg:px-12 pt-5 pb-4 flex flex-col sm:flex-row items-center justify-between gap-5 border-b" style={{ borderColor: 'var(--dl-line)' }}>
              <div className="flex items-center gap-5 text-center sm:text-left min-w-0">
                <div className="dl-medallion w-16 h-16 lg:w-20 lg:h-20 shrink-0">
                  <Trophy className="w-8 h-8 lg:w-10 lg:h-10" />
                </div>
                <div className="min-w-0">
                  <span className="dl-eyebrow" style={{ color: 'var(--dl-accent)' }}>
                    {levelLabel(activeScope?.drawLevel || activeLevel)} Level &middot; Lucky Draw
                  </span>
                  <h1 className="dl-display dl-gold-text uppercase mt-1" style={{ fontSize: 'clamp(32px, 3.4vw, 56px)' }}>
                    WINNERS DECLARED
                  </h1>
                  {(activeScope?.drawLevel || activeLevel) === 'BSM' && revealScopeText(activeScope?.scopeName) ? (
                    /* Silver draw: the location first (always fully visible), then the Silver names (truncated) */
                    <p
                      data-testid="winners-location-line"
                      className="mt-1.5 font-semibold flex items-baseline justify-center sm:justify-start gap-2 min-w-0"
                      style={{ fontSize: 'var(--dl-fs-md)', color: 'var(--dl-text-md)' }}
                    >
                      <span data-testid="winners-location-name" className="shrink-0 whitespace-nowrap" style={{ color: '#fff', fontWeight: 800 }}>
                        <span aria-hidden="true">📍 </span>
                        {revealScopeText(activeScope?.scopeName)}
                      </span>
                      {activeScope?.bsmName && (
                        <span data-testid="winners-silver-names" className="min-w-0 truncate" title={`${levelLabel('BSM')}: ${activeScope.bsmName}`}>
                          &middot; {levelLabel('BSM')}: {activeScope.bsmName}
                        </span>
                      )}
                    </p>
                  ) : activeScope?.bsmName ? (
                    <p className="mt-1.5 font-semibold truncate" style={{ fontSize: 'var(--dl-fs-md)', color: 'var(--dl-text-md)' }} title={activeScope.bsmName}>
                      {levelLabel('BSM')}: {activeScope.bsmName}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="dl-panel px-7 py-4 text-center shrink-0" style={{ boxShadow: 'var(--dl-shadow-accent)' }}>
                <span className="dl-eyebrow block">Total Gifts Declared</span>
                <span className="dl-num block mt-1" style={{ fontSize: 'clamp(32px, 3vw, 48px)', color: 'var(--dl-text-hi)' }}>
                  <span style={{ color: 'var(--dl-accent)' }}>{totalDeclared}</span>
                  <span style={{ color: 'var(--dl-text-lo)' }}> / </span>
                  {totalAllocated}
                </span>
              </div>
            </div>

            {/* Complete Winners List Grid — Readable from a Distance */}
            <div
              ref={winnersScrollRef}
              data-testid="winners-scroll-container"
              className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden px-4 sm:px-8 lg:px-12 pt-5 pb-8 sm:pb-10"
            >
              <div className={winnerGridClass}>
                {winnersList.map((w: any, idx: number) => (
                  <div
                    key={w.id || `${w.coupon_id}-${idx}`}
                    data-testid={isFeaturedWinnerDraw ? 'featured-winner-card' : undefined}
                    className={`winner-card dl-card dl-winner-card dl-enter w-full min-w-0 h-full px-5 py-4 lg:px-6 flex flex-col gap-2.5${isFeaturedWinnerDraw ? ' dl-winner-card--featured' : ''}`}
                    style={{ ['--dl-delay' as any]: `${Math.min(idx, 24) * 40}ms` }}
                  >
                    {/* Winner # */}
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="dl-badge dl-badge-accent shrink-0">
                        WINNER #{idx + 1}
                      </span>
                    </div>

                    {/* Customer Name (largest text on the card) + Loan No */}
                    <div className="min-w-0 w-full space-y-1.5">
                      <h2
                        className="dl-winner-name whitespace-normal"
                        style={{ wordBreak: 'normal', overflowWrap: 'anywhere' }}
                        title={w.customer_name || undefined}
                      >
                        {w.customer_name || 'Dhanlakshmi Customer'}
                      </h2>

                      <div
                        className="flex items-center gap-2 font-semibold min-w-0"
                        style={{ fontSize: 'var(--dl-fs-sm)', color: 'var(--dl-text-md)' }}
                        data-testid="winner-card-loan"
                      >
                        <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--dl-gold-400)' }} />
                        <span className="truncate dl-mono" title={getWinnerLoanNumber(w) || undefined}>
                          Loan No: {getWinnerLoanNumber(w) || 'Not Available'}
                        </span>
                      </div>
                    </div>

                    {/* Prize */}
                    <div
                      className="flex items-center gap-2.5 px-3.5 py-2 min-w-0"
                      style={{ borderRadius: 'var(--dl-radius-md)', background: 'var(--dl-accent-soft)', border: '1px solid var(--dl-line)' }}
                    >
                      <Gift className="w-5 h-5 shrink-0" style={{ color: 'var(--dl-gold-300)' }} />
                      <span className="dl-display truncate" style={{ fontSize: 'var(--dl-fs-md)', fontWeight: 800, color: 'var(--dl-gold-200)' }} title={w.prize_name || activePrizeName || undefined}>
                        {w.prize_name || activePrizeName}
                      </span>
                    </div>

                    {/* Retailer + Coupon */}
                    <div
                      className="mt-auto pt-2.5 border-t dl-divider flex items-center justify-between gap-3 min-w-0"
                      style={{ fontSize: 'var(--dl-fs-xs)', color: 'var(--dl-text-lo)' }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Store className="w-4 h-4 shrink-0" />
                        <span className="truncate" title={w.shop_name || undefined}>{w.shop_name || '—'}</span>
                      </div>
                      <div className="flex items-center gap-1.5 min-w-0 shrink-0 max-w-[50%]" title={w.coupon_id}>
                        <Ticket className="w-4 h-4 shrink-0" style={{ color: 'var(--dl-gold-400)' }} />
                        <span className="truncate dl-mono font-semibold" style={{ color: 'var(--dl-text-md)' }}>{w.coupon_id}</span>
                      </div>
                    </div>

                    {isTharPrize && w.loan_number && (
                      <div className="pt-2 border-t dl-divider dl-mono" style={{ fontSize: 'var(--dl-fs-xs)', color: 'var(--dl-gold-200)' }}>
                        Official Loan No: <strong style={{ color: 'var(--dl-text-hi)' }}>{w.loan_number}</strong>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

          </div>
        ) : stage === 'WHEEL_READY' && activeBatch && !activeBatch.isCompleted ? (
          /* VIEW B: CLEAN WHEEL-ONLY STAGE (CENTERED WHEEL + ONE CLEAR DRAW BUTTON) */
          <main
            id="wheel-only-stage"
            ref={wheelStageElRef}
            className="dl-screen-content min-h-0 flex flex-col items-center justify-center px-4 py-2 overflow-hidden"
          >
            <div
              ref={wheelContentElRef}
              className="flex flex-col items-center justify-center w-full max-w-[1440px]"
            >
              {isFollowerBatch && (
                <div
                  data-testid="remote-draw-banner"
                  className="mb-3 px-4 py-1.5 rounded-full flex items-center gap-2 font-bold uppercase tracking-wider shrink-0"
                  style={{
                    fontSize: 'var(--dl-fs-xs)',
                    background: 'rgba(212,175,55,0.16)',
                    border: '1px solid rgba(212,175,55,0.55)',
                    color: 'var(--dl-gold-200)'
                  }}
                >
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  <span>Draw in progress &mdash; {activeScope?.scopeName}</span>
                </div>
              )}
              {/* Level line. The location name is shown once: in the header, or here on phones (header too narrow). */}
              <div className="text-center mb-2 shrink-0 max-w-full">
                <span className="dl-eyebrow" style={{ color: 'var(--dl-accent)' }}>
                  {levelLabel(activeScope?.drawLevel || activeLevel)} Level &middot; Lucky Draw &middot; {countNoun(activeBatch.totalWinnersCount, 'Gift', 'Gifts')}
                </span>
                {activeScope?.scopeName && (
                  <span className="sm:hidden block mt-1 dl-display truncate" style={{ fontSize: 'var(--dl-fs-md)', fontWeight: 800, color: 'var(--dl-text-hi)' }} title={activeScope.scopeName}>
                    {activeScope.scopeName}
                  </span>
                )}
              </div>
              <SpinWheel
                segments={wheelSegments}
                giftCount={activeBatch?.totalWinnersCount}
                winningIndex={winningIndex}
                isSpinning={isSpinning}
                onSpinEnd={handleSpinEnd}
                prizeName={activePrizeName}
                size={wheelSize}
                wheelSymmetric={wheelSymmetric}
                spinDurationMs={getSpinDurationMs(activeScope?.drawLevel || activeLevel)}
                spinStartedAtLocalMs={spinStartedAtLocalMs}
                variant="broadcast"
                showSlotMachine={isTharPrize}
                showFullLoanNumbers={isTharPrize}
                winningLoanNumber={
                  isTharPrize
                    ? activeBatch?.currentWinner?.loan_number || activeBatch?.currentWinner?.coupon_id || null
                    : null
                }
                winnerCustomerName={isTharPrize ? activeBatch?.currentWinner?.customer_name || null : null}
              />

            </div>
          </main>
        ) : (
          /* VIEW C: INTERMEDIATE SELECTING_LOCATION STATE (NO WHEEL, NO DRAW BUTTON, NO STALE DATA) */
          <main
            id="selecting-location-stage"
            className="dl-screen-content min-h-0 flex flex-col items-center justify-center px-4 py-2 overflow-hidden"
          >
            {(statusLoading || loadingNext) && !showLocationPopup && (
              <div className="w-full max-w-2xl flex flex-col items-center gap-4" aria-busy="true">
                <div className="dl-skeleton w-full h-12" style={{ borderRadius: 'var(--dl-radius-pill)' }} />
                <div className="dl-skeleton w-full h-24" />
                <div className="dl-skeleton w-full h-16" />
                <span className="dl-eyebrow" style={{ color: 'var(--dl-gold-300)' }}>
                  Loading Available {activeLevel === 'BSM' ? 'Locations' : `${levelLabel(activeLevel)} Scopes`}...
                </span>
              </div>
            )}
          </main>
        )}

      {/* Bottom action bar (3rd grid row): NEXT on the winners screen, DRAW on the wheel screen */}
      {revealMode ? null : stage === 'WINNERS_SCREEN' && activeBatch?.isCompleted ? (
        /* NEXT is always fully visible; the winners grid scrolls above it */
        <div className="dl-action-bar dl-topbar">
          <button
            id="winners-next-button"
            type="button"
            onClick={handleNextAfterWinners}
            disabled={loadingNext}
            className="dl-btn-gold px-16 py-4 cursor-pointer flex items-center justify-center gap-3"
            style={{ fontSize: 'var(--dl-fs-lg)', minWidth: 280 }}
          >
            {loadingNext ? (
              <>
                <RotateCw className="w-6 h-6 animate-spin" />
                <span>LOADING NEXT...</span>
              </>
            ) : (
              <>
                <span>NEXT</span>
                <ArrowRight className="w-6 h-6" />
              </>
            )}
          </button>
        </div>
      ) : stage === 'WHEEL_READY' && activeBatch && !activeBatch.isCompleted ? (
        <div className="dl-action-bar dl-topbar">{drawButtonBlock}</div>
      ) : null}

      {/* --- LOCATION / LEVEL SELECTION POPUP MODAL --- */}
      {showThankYou && <ThankYouScreen soundOn={!isMuted} actions={thankYouActions} />}

      {showLocationPopup && !showThankYou && (
        <div className="fixed inset-0 z-50 bg-[rgba(4,6,12,0.84)] backdrop-blur-md flex items-center justify-center p-3 sm:p-4">
          {/* Lock stays reachable while the list popup covers the top bar */}
          <button
            type="button"
            onClick={handleExitDraw}
            data-testid="popup-lock-button"
            className="dl-icon-btn absolute right-3 top-3 sm:right-5 sm:top-5 cursor-pointer"
            title="Lock Draw Screen"
            aria-label="Lock Draw Screen"
          >
            <LogOut className="w-5 h-5" />
          </button>
          <div className="dl-modal dl-modal-fit dl-enter w-full max-w-2xl p-6 sm:p-8">

            {/* Close button only when switching from an already-loaded active batch */}
            {stage === 'WHEEL_READY' && activeBatch && !activeBatch.isCompleted && (
              <button
                type="button"
                onClick={() => setShowLocationPopup(false)}
                className="dl-icon-btn absolute right-5 top-5 cursor-pointer"
                title="Close popup"
              >
                <X className="w-5 h-5" />
              </button>
            )}

            {/* DRAW LOCK banner (the lock is changed in the database only) */}
            {drawsLocked && (
              <div data-testid="draws-locked-banner" role="alert" className="dl-alert dl-alert-warning mb-5 shrink-0">
                <Lock className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--dl-warning)' }} aria-hidden="true" />
                <div>
                  <span className="font-bold" style={{ color: 'var(--dl-text-hi)' }}>Draws are locked</span>{' '}
                  — no new draw can be started. Contact the administrator. A draw already in progress can still be finished.
                </div>
              </div>
            )}

            {/* Unmapped Retailers Warning Banner */}
            {(status?.unmapped_retailers_count || 0) > 0 && (
              <div className="dl-alert dl-alert-warning mb-5 shrink-0">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--dl-warning)' }} />
                <div>
                  <span className="font-bold" style={{ color: 'var(--dl-text-hi)' }}>
                    {status?.unmapped_retailers_count} unmapped paid retailer{status?.unmapped_retailers_count === 1 ? '' : 's'}
                  </span>{' '}
                  ({Number(status?.unmapped_coupons_count || 0).toLocaleString('en-IN')} assigned coupon{status?.unmapped_coupons_count === 1 ? '' : 's'})
                  {' '}excluded from draw eligibility (missing active {levelLabel('BSM')} / location mapping).
                </div>
              </div>
            )}

            {/* Case A: ALL 4 LEVELS COMPLETED */}
            {status?.allLevelsCompleted ? (
              <div className="text-center py-4 space-y-5">
                <div className="dl-medallion mx-auto">
                  <Trophy className="w-8 h-8" />
                </div>
                <h2 className="dl-display dl-gold-text" style={{ fontSize: 'var(--dl-fs-xl)' }}>
                  ALL DRAW LEVELS COMPLETED!
                </h2>
                <p style={{ color: 'var(--dl-text-md)', fontSize: 'var(--dl-fs-xs)' }}>
                  All eligible {levelLabel('BSM')}, {levelLabel('ASM')}, {levelLabel('RSM')}, and {levelLabel('ZSM')} draws have been declared and saved.
                </p>
                <div className="grid grid-cols-4 gap-3 pt-2">
                  <div className="dl-stat">
                    <span className="dl-num block" style={{ fontSize: 'var(--dl-fs-xl)', color: 'var(--dl-gold-300)', lineHeight: 1.1 }}>{status.bsm.completedCount}</span>
                    <span className="dl-eyebrow" style={{ letterSpacing: '0.12em' }}>{levelLabel('BSM')} Locations</span>
                  </div>
                  <div className="dl-stat">
                    <span className="dl-num block" style={{ fontSize: 'var(--dl-fs-xl)', color: 'var(--dl-gold-300)', lineHeight: 1.1 }}>{status.asm.completedCount}</span>
                    <span className="dl-eyebrow" style={{ letterSpacing: '0.12em' }}>{levelLabel('ASM')} Draws</span>
                  </div>
                  <div className="dl-stat">
                    <span className="dl-num block" style={{ fontSize: 'var(--dl-fs-xl)', color: 'var(--dl-gold-300)', lineHeight: 1.1 }}>{status.rsm.completedCount}</span>
                    <span className="dl-eyebrow" style={{ letterSpacing: '0.12em' }}>{levelLabel('RSM')} Draws</span>
                  </div>
                  <div className="dl-stat">
                    <span className="dl-num block" style={{ fontSize: 'var(--dl-fs-xl)', color: 'var(--dl-gold-300)', lineHeight: 1.1 }}>{status.zsm.completedCount}</span>
                    <span className="dl-eyebrow" style={{ letterSpacing: '0.12em' }}>{levelLabel('ZSM')} Draws</span>
                  </div>
                </div>
              </div>
            ) : isCurrentLevelCompleted && nextSequentialLevel ? (
              /* Case B: CURRENT LEVEL COMPLETED -> ADVANCE TO NEXT LEVEL */
              <div className="text-center py-4 space-y-6">
                <div
                  className="w-16 h-16 rounded-full flex items-center justify-center mx-auto"
                  style={{ background: 'var(--dl-success-soft)', border: '1px solid rgba(95,212,164,0.4)', color: 'var(--dl-success)' }}
                >
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <div>
                  <h2 className="dl-display dl-gold-text" style={{ fontSize: 'var(--dl-fs-xl)' }}>
                    {levelLabel(activeLevel, 'upper')} LEVEL COMPLETED
                  </h2>
                  <p className="mt-2" style={{ color: 'var(--dl-text-md)', fontSize: 'var(--dl-fs-xs)' }}>
                    All eligible {levelLabel(activeLevel)} draws and allocated gifts have been declared.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (isLevelOrderLocked(status, nextSequentialLevel)) return;
                    setActiveLevel(nextSequentialLevel);
                    setSelectedScopeId(firstDrawableId(status, nextSequentialLevel));
                  }}
                  className="dl-btn-gold w-full py-4 px-6 flex items-center justify-center gap-2 cursor-pointer"
                  style={{ fontSize: 'var(--dl-fs-sm)' }}
                >
                  <span>PROCEED TO {levelLabel(nextSequentialLevel, 'upper')} LEVEL</span>
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            ) : (
              /* Case C: SELECT PENDING LOCATION / SCOPE
                 Steps + title + START stay in view; the list and the selected scope scroll in between. */
              <div className="flex flex-col gap-5 min-h-0 flex-1">
                {/* Sequential Hierarchy Progress Bar: BSM -> ASM -> RSM -> ZSM */}
                <div className="dl-steps shrink-0">
                  {(['BSM', 'ASM', 'RSM', 'ZSM'] as DrawLevel[]).map((lvl, idx) => {
                    const lvlDone =
                      (lvl === 'BSM' && status?.bsm.isCompleted) ||
                      (lvl === 'ASM' && status?.asm.isCompleted) ||
                      (lvl === 'RSM' && status?.rsm.isCompleted) ||
                      (lvl === 'ZSM' && status?.zsm.isCompleted);
                    const lvlLocked = isLevelOrderLocked(status, lvl);
                    const isCurr = activeLevel === lvl;
                    const lvlLockReason =
                      lvl === 'ASM' ? status?.asm.lockReason : lvl === 'RSM' ? status?.rsm.lockReason : lvl === 'ZSM' ? status?.zsm.lockReason : null;
                    return (
                      <React.Fragment key={lvl}>
                        {idx > 0 && <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--dl-text-lo)' }} />}
                        <button
                          type="button"
                          title={lvlLocked ? lvlLockReason || `${levelLabel(lvl)} locked` : status?.progress?.[lvl]?.label || levelLabel(lvl)}
                          className={`dl-step${lvlLocked ? '' : ' cursor-pointer'}`}
                          data-state={isCurr ? 'current' : lvlDone ? 'done' : lvlLocked ? 'locked' : 'open'}
                          data-testid={`level-step-${lvl}`}
                          aria-pressed={isCurr}
                          disabled={lvlLocked}
                          onClick={() => {
                            // Any level can be opened (with the order enforced: only unlocked ones)
                            if (lvlLocked || isCurr) return;
                            setActiveLevel(lvl);
                            setErrorMessage('');
                            setSelectedScopeId(firstDrawableId(status, lvl));
                          }}
                        >
                          {lvlLocked && <Lock className="w-3 h-3 shrink-0" />}
                          {lvlDone && <CheckCircle2 className="w-3 h-3 shrink-0" />}
                          <span>{levelLabel(lvl)}</span>
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b dl-divider pb-5 shrink-0">
                  <div className="min-w-0">
                    <span className="dl-badge dl-badge-accent">
                      {levelLabel(activeLevel, 'upper')} LEVEL
                    </span>
                    <h2 className="dl-display mt-3" style={{ fontSize: 'var(--dl-fs-lg)', fontWeight: 800, color: 'var(--dl-text-hi)' }}>
                      {activeLevel === 'BSM' ? `Select ${levelLabel('BSM')} Location for Draw` : `Select Pending ${levelLabel(activeLevel)} Scope`}
                    </h2>
                    {status?.progress?.[activeLevel]?.label && (
                      <p
                        className="mt-1.5 font-semibold"
                        style={{ fontSize: 'var(--dl-fs-2xs)', color: 'var(--dl-text-lo)' }}
                        data-testid="campaign-level-progress"
                        title={`All ${levelPluralLabel('ZSM')}: completed / eligible (per ${levelLabel('ZSM')})`}
                      >
                        {status.progress[activeLevel].label}
                      </p>
                    )}
                  </div>
                  <div className="text-left sm:text-right shrink-0 flex flex-col items-start sm:items-end gap-0.5" style={{ fontSize: 'var(--dl-fs-2xs)', color: 'var(--dl-text-lo)' }}>
                    <span className="flex items-center justify-end gap-1.5 font-bold" style={{ color: 'var(--dl-gold-300)', fontSize: 'var(--dl-fs-xs)' }}>
                      {statusRefreshing && (
                        <RotateCw
                          className="w-3.5 h-3.5 animate-spin"
                          aria-label="Refreshing list"
                          data-testid="status-refreshing"
                        />
                      )}
                      {pendingItems.length} Pending
                    </span>
                    {status && (
                      <span>
                        {activeLevel === 'BSM'
                          ? status.bsm.completedCount
                          : activeLevel === 'ASM'
                            ? status.asm.completedCount
                            : activeLevel === 'RSM'
                              ? status.rsm.completedCount
                              : status.zsm.completedCount}{' '}
                        Completed
                      </span>
                    )}
                  </div>
                </div>

                {statusRefreshFailed && !statusLoading && !statusRefreshing && (
                  <div
                    role="status"
                    data-testid="status-refresh-failed"
                    className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 mb-3 font-semibold"
                    style={{
                      fontSize: 'var(--dl-fs-2xs)',
                      color: 'var(--dl-text-lo)',
                      border: '1px solid rgba(248, 113, 113, 0.45)',
                      background: 'rgba(127, 29, 29, 0.25)'
                    }}
                  >
                    <span>Couldn&rsquo;t refresh the list.</span>
                    <button
                      type="button"
                      onClick={() => void fetchStatus(true, false, Boolean(status))}
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-bold"
                      style={{ color: 'var(--dl-gold-300)', border: '1px solid var(--dl-gold-300)' }}
                      data-testid="status-refresh-retry"
                    >
                      <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Retry
                    </button>
                  </div>
                )}

                {statusLoading ? (
                  <div className="space-y-3 py-2 min-h-0 overflow-y-auto" aria-busy="true">
                    <div className="dl-skeleton h-4 w-56" />
                    <div className="dl-skeleton h-12 w-full" />
                    <div className="dl-skeleton h-28 w-full" />
                    <span className="dl-eyebrow block text-center pt-1">Loading eligible {levelLabel(activeLevel)} scopes...</span>
                  </div>
                ) : pendingItems.length > 0 ? (
                  <>
                    <div className="dl-modal-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden space-y-5">
                      <div>
                        <label className="dl-eyebrow block mb-2.5" style={{ color: 'var(--dl-gold-300)', letterSpacing: '0.16em' }}>
                          {activeLevel === 'BSM'
                            ? 'Available Locations (Pending Gifts)'
                            : `Available ${levelLabel(activeLevel)} Draw Scopes`}
                        </label>
                        <select
                          value={selectedItem ? getIdForLevelItem(selectedItem, activeLevel) : ''}
                          onChange={(e) => {
                            setSelectedScopeId(e.target.value);
                            setErrorMessage('');
                          }}
                          className="dl-select"
                        >
                          {!selectedItem && <option value="" disabled>Select a draw…</option>}
                          {dropdownItems.map((item) => {
                            const id = getIdForLevelItem(item, activeLevel);
                            const name = getNameForLevelItem(item, activeLevel);
                            // Diamond name ("Diamond — Sandip Karale"); Diamond items already carry it in their own name
                            const zsmTag = item.zsm_name && activeLevel !== 'ZSM' ? ` — ${item.zsm_name}` : '';
                            const bsmTag = activeLevel === 'BSM' && item.bsm_name ? ` — ${levelLabel('BSM')}: ${item.bsm_name}` : '';
                            const allocTag = !item.is_completed && item.allocation_missing ? ' — allocation missing' : '';
                            const locked = !item.is_completed && !isDrawableItem(item);
                            const lockTag = locked ? ` ${lockedOptionNote(item)}` : '';
                            const prog = item.is_completed
                              ? ` — Completed (${countNoun(item.total_gifts, 'Gift', 'Gifts')})`
                              : isInterruptedItem(item, liveBatchId)
                                ? ' — Interrupted — resume'
                                : item.active_batch
                                  ? ` [In Progress: ${item.active_batch.revealed_winners_count}/${item.active_batch.total_winners_count} Declared]`
                                  : ` — ${countNoun(item.total_gifts, 'Gift', 'Gifts')}`;
                            return (
                              <option key={id} value={id} disabled={Boolean(item.is_completed) || locked}>
                                {locked ? '🔒 ' : ''}
                                {name}
                                {zsmTag}
                                {bsmTag} — {countNoun(item.customer_assigned_coupons, 'Coupon', 'Coupons')}
                                {prog}
                                {allocTag}
                                {lockTag}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      {selectedItem && (
                        <div className="dl-card p-5 space-y-4" style={{ boxShadow: 'var(--dl-shadow-accent)' }}>
                          <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <span className="dl-eyebrow block">Selected</span>
                              <strong className="dl-display block truncate mt-1" style={{ fontSize: 'var(--dl-fs-lg)', fontWeight: 800 }} title={getNameForLevelItem(selectedItem, activeLevel)}>
                                {getNameForLevelItem(selectedItem, activeLevel)}
                              </strong>
                            </div>
                            <div className="text-right shrink-0">
                              <span className="dl-num block" style={{ fontSize: 'var(--dl-fs-2xl)', color: 'var(--dl-accent)', lineHeight: 1 }}>
                                {selectedItem.total_gifts}
                              </span>
                              <span className="dl-eyebrow">Total Gifts</span>
                            </div>
                          </div>

                          {selectedIsInterrupted && !selectedIsLocked && (
                            <div
                              data-testid="selected-draw-interrupted"
                              role="status"
                              className="flex items-start gap-2 rounded-lg px-3 py-2 font-semibold w-full min-w-0"
                              style={{ fontSize: 'var(--dl-fs-sm)', color: 'var(--dl-gold-200)', border: '1px solid var(--dl-line-strong)', background: 'rgba(212,175,55,0.10)' }}
                            >
                              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                              <span className="min-w-0 flex-1" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.4 }}>
                                Interrupted &mdash; resume. This draw was started but not finished. Its winners are saved: Resume shows them (nothing is drawn again).
                              </span>
                            </div>
                          )}

                          {selectedIsLocked && (
                            <div
                              data-testid="selected-draw-locked"
                              role="status"
                              className="flex items-start gap-2 rounded-lg px-3 py-2 font-semibold w-full min-w-0"
                              style={{ fontSize: 'var(--dl-fs-sm)', color: 'var(--dl-gold-200)', border: '1px solid var(--dl-line-strong)', background: 'rgba(212,175,55,0.10)' }}
                            >
                              <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                              <span className="min-w-0 flex-1" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.4 }}>
                                {selectedItem.lock_reason || 'Locked: opens after both 116-prize draws are completed.'}
                              </span>
                            </div>
                          )}

                          {!selectedIsLocked && prizesLoading && (
                            <div
                              data-testid="gifts-loading"
                              role="status"
                              className="pt-4 border-t dl-divider flex items-center gap-2 font-semibold"
                              style={{ fontSize: 'var(--dl-fs-xs)', color: 'var(--dl-text-lo)' }}
                            >
                              <RotateCw className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                              <span>Loading gifts…</span>
                            </div>
                          )}
                          {!selectedIsLocked && prizesFailed && (
                            <div
                              data-testid="gifts-load-failed"
                              role="alert"
                              className="pt-4 border-t dl-divider flex items-center justify-between gap-3 font-semibold"
                              style={{ fontSize: 'var(--dl-fs-xs)', color: 'var(--dl-danger)' }}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                                <span className="min-w-0" title={prizesForSelection.error || undefined}>Couldn&rsquo;t load gifts</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => setPrizesReloadNonce((n) => n + 1)}
                                data-testid="gifts-retry"
                                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-bold shrink-0 cursor-pointer"
                                style={{ color: 'var(--dl-gold-300)', border: '1px solid var(--dl-gold-300)' }}
                              >
                                <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                                Retry
                              </button>
                            </div>
                          )}
                          {popupPrizesPreview.length > 0 && (
                            <div className="space-y-3 pt-4 border-t dl-divider" data-testid="gifts-panel">
                              <div
                                data-testid="gifts-list-scroll"
                                className="dl-gifts-scroll flex flex-wrap content-start gap-2 max-h-[clamp(112px,18vh,180px)] sm:max-h-[clamp(140px,22vh,205px)] pr-1.5"
                              >
                                {sortByPrizeDisplay(popupPrizesPreview, (p: any) => ({ name: p.name, id: p.prize_id ?? p.id })).map((p: any, i: number) => {
                                  const rem = Number(p.remaining_quantity ?? p.available_quantity ?? 0);
                                  const needQty = Number(p.quantity || 1);
                                  const isShort = !selectedIsResume && (Boolean(p.missing_allocation) || rem < needQty);
                                  return (
                                    <span
                                      key={i}
                                      className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1 font-semibold max-w-full min-w-0"
                                      title={p.name}
                                      style={{
                                        fontSize: 'var(--dl-fs-xs)',
                                        borderRadius: 'var(--dl-radius-pill)',
                                        background: isShort ? 'var(--dl-danger-soft)' : 'rgba(255,255,255,0.04)',
                                        border: `1px solid ${isShort ? 'rgba(243,145,145,0.45)' : 'var(--dl-line)'}`,
                                        color: isShort ? 'var(--dl-danger)' : 'var(--dl-gold-200)',
                                      }}
                                    >
                                      <Gift className="w-4 h-4 shrink-0" />
                                      <span className="truncate min-w-0">{p.name}</span>
                                      <span
                                        className="dl-num px-2 py-0.5"
                                        style={{ fontSize: 'var(--dl-fs-2xs)', borderRadius: 'var(--dl-radius-pill)', background: isShort ? 'rgba(243,145,145,0.18)' : 'var(--dl-accent-soft)', color: isShort ? 'var(--dl-danger)' : 'var(--dl-text-hi)' }}
                                      >
                                        x{needQty}
                                        {isShort ? ` (${rem} left)` : ''}
                                      </span>
                                    </span>
                                  );
                                })}
                              </div>
                              {newDrawAllocationError && (
                                <div className="p-3 flex items-start gap-2.5" style={{ fontSize: 'var(--dl-fs-xs)', borderRadius: 'var(--dl-radius-md)', background: 'var(--dl-danger-soft)', border: '1px solid rgba(243,145,145,0.45)', color: 'var(--dl-danger)' }}>
                                  <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                                  <span>{newDrawAllocationError}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {Number(selectedItem?.excluded_no_loan_number_count || 0) > 0 && (
                            <div className="p-3 flex items-center gap-2.5" style={{ fontSize: 'var(--dl-fs-xs)', borderRadius: 'var(--dl-radius-md)', background: 'rgba(242,194,107,0.1)', border: '1px solid rgba(242,194,107,0.4)', color: 'var(--dl-warning)' }}>
                              <AlertCircle className="w-5 h-5 shrink-0" />
                              <span>
                                Warning: {selectedItem.excluded_no_loan_number_count} customer(s) in this scope are excluded because their loan number is missing.
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {errorMessage && (
                        <div
                          role="alert"
                          className="p-3 flex items-start justify-between gap-2"
                          style={{ fontSize: 'var(--dl-fs-xs)', borderRadius: 'var(--dl-radius-md)', background: 'var(--dl-danger-soft)', border: '1px solid rgba(243,145,145,0.5)', color: 'var(--dl-danger)' }}
                        >
                          <div className="flex items-start gap-2">
                            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                            <span>{errorMessage}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setErrorMessage('')}
                            className="text-red-300 hover:text-white cursor-pointer shrink-0"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      {isRemoteDrawRunning && (
                        <div
                          data-testid="modal-remote-draw-banner"
                          className="dl-alert dl-alert-warning"
                        >
                          <AlertCircle className="w-5 h-5 shrink-0" />
                          <span>Draw in progress &mdash; {activeRemoteDraw?.scopeName}</span>
                        </div>
                      )}
                    </div>

                    {/* START is hidden (not dimmed) for a locked item, and when nothing can be drawn yet */}
                    {selectedItem && !selectedIsLocked ? (
                      <button
                        type="button"
                        onClick={startingBatch && startSlow ? handleRetryStart : handleStartSelectedDraw}
                        disabled={(startingBatch && !startSlow) || (!startingBatch && Boolean(startBlockReason))}
                        data-testid="start-selected-draw"
                        data-resume={selectedIsInterrupted ? 'true' : undefined}
                        data-state={startingBatch ? (startSlow ? 'slow' : 'preparing') : startBlockReason ? 'blocked' : 'ready'}
                        title={startBlockReason || undefined}
                        className="dl-btn-gold w-full py-4 px-6 shrink-0 cursor-pointer flex items-center justify-center gap-3 disabled:opacity-50 disabled:cursor-not-allowed"
                        style={{ fontSize: 'var(--dl-fs-md)' }}
                      >
                        {startingBatch && startSlow ? (
                          <>
                            <RotateCw className="w-6 h-6" />
                            <span>Taking longer than usual — Retry</span>
                          </>
                        ) : startingBatch ? (
                          <>
                            <RotateCw className="w-6 h-6 animate-spin" />
                            <span>Preparing {startingKind || drawKindLabel(activeLevel, selectedItem?.sub_draw)} draw…</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-6 h-6" style={{ fill: 'currentColor' }} />
                            <span className="min-w-0 text-center" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }} title={getNameForLevelItem(selectedItem, activeLevel)}>
                              {selectedIsInterrupted ? 'RESUME DRAW' : 'START DRAW'} FOR {getNameForLevelItem(selectedItem, activeLevel).toUpperCase()}
                            </span>
                          </>
                        )}
                      </button>
                    ) : null}
                    {selectedItem && !selectedIsLocked && !startingBatch && startBlockReason && (
                      <p
                        data-testid="start-block-reason"
                        role="status"
                        className="flex items-center justify-center gap-2 text-center font-semibold -mt-1"
                        style={{ fontSize: 'var(--dl-fs-xs)', color: 'var(--dl-text-md)' }}
                      >
                        {(statusRefreshing || prizesLoading) && <RotateCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />}
                        <span>{startBlockReason}</span>
                      </p>
                    )}
                    {selectedItem && !selectedIsLocked ? null : !selectedItem ? (
                      <div
                        data-testid="no-drawable-scope"
                        className="dl-alert dl-alert-warning shrink-0 flex items-start gap-2"
                        style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
                      >
                        <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          No {levelLabel(activeLevel)} draw can be started yet.{activeLevel === 'ZSM' ? ' Locked draws open after both 116-prize draws are completed.' : ''}
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="dl-alert dl-alert-warning justify-center text-center">
                    {statusRefreshing ? (
                      <span className="inline-flex items-center gap-2">
                        <RotateCw className="w-4 h-4 animate-spin" />
                        Updating {levelLabel(activeLevel)} list...
                      </span>
                    ) : (
                      <>No pending eligible scopes found at {levelLabel(activeLevel)} level.</>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
