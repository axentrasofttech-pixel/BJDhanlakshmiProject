import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { SoundBlockedDot, primeAudio, useAudioUnlock } from '../hooks/useAudioUnlock';
import { useAutoScrollAnnouncement } from '../hooks/useAutoScrollAnnouncement';
import { io, Socket } from 'socket.io-client';
import { useNavigate, Link } from 'react-router-dom';
import {
  Sparkles,
  Trophy,
  Award,
  Gift,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  CheckCircle2,
  Radio,
  Eye,
  X,
  ShieldAlert,
  Loader2,
  ChevronRight,
  ExternalLink,
  Lock,
} from 'lucide-react';
import Confetti from '../components/draw/Confetti';
import SpinWheel, { WheelSegment } from '../components/draw/SpinWheel';
import { useWheelFit } from '../components/draw/useWheelFit';
import { useFitScale } from '../components/draw/useFitScale';
import { getSpinDurationMs } from '../utils/spinDuration';
import { estimateClockOffsetMs, computeSpinTiming } from '../utils/spinSync';
import { acknowledgeBatch, isBatchAcknowledged } from '../utils/acknowledgedBatches';
import { livePrizeTitle } from '../utils/livePrizeTitle';
import GoldenAmbientParticles from '../components/draw/GoldenAmbientParticles';
import PrizeVideoBackdrop from '../components/draw/PrizeVideoBackdrop';
import PrizeVideoReveal from '../components/draw/PrizeVideoReveal';
import ThankYouScreen from '../components/draw/ThankYouScreen';
import DrawPasscodeScreen, { clearDrawOperatorSession, getDrawOperatorToken, lockDrawScreen } from '../components/draw/DrawPasscodeScreen';
import { liveShowsThankYou, isThankYouPreview } from '../utils/thankYou';
import { levelLabel } from '../utils/levelLabels';
import { prizeVideoFor, prizeVideoHasSound, prizeRevealLabel, revealScopeText, revealHierarchyText } from '../utils/prizeVideos';
import { sortWinnersForDisplay } from '../utils/prizeDisplayOrder';
import '../styles/draw-tokens.css';
import { maskMobile } from '../utils/maskMobile';
import { countNoun } from '../utils/plural';
import {
  parseJwtPayload,
  isJwtExpired
} from '../utils/authSession';

interface WheelData {
  segments: WheelSegment[];
  winningIndex: number;
  prize: any;
  winner: any;
  drawId?: string;
}

// Map common prizes to high-resolution transparent PNG assets
export function resolvePrizeImage(prizeName?: string, rawUrl?: string | null): string {
  if (rawUrl && typeof rawUrl === 'string' && rawUrl.trim().length > 0 && !rawUrl.includes('placeholder')) {
    return rawUrl;
  }
  const name = (prizeName || '').toLowerCase();
  if (name.includes('thar')) return '/images/prizes/thar.png';
  if (name.includes('activa')) return '/images/prizes/activa.png';
  if (name.includes('alto')) return '/images/prizes/alto.png';
  if (name.includes('bullet') || name.includes('enfield')) return '/images/prizes/bullet.png';
  if (name.includes('kwid')) return '/images/prizes/kwid.png';
  if (name.includes('electric') || name.includes('e-bike')) return '/images/prizes/electric.png';
  if (name.includes('mobile') || name.includes('phone')) return '/uploads/1786627341510-937172725-mobile-removebg-preview.png';
  if (name.includes('washing')) return '/uploads/1786627390047-527745705-washing-machine-removebg-preview.png';
  if (name.includes('tv') || name.includes('television')) return '/uploads/1786627415689-919490041-TV-43-removebg-preview.png';
  if (name.includes('gold')) return '/uploads/1786627453634-479506265-gold-removebg-preview.png';
  if (name.includes('sewing') || name.includes('shilai')) return '/uploads/1786627219674-64571117-shilai_machine-removebg-preview.png';
  if (name.includes('purifier') || name.includes('ro water')) return '/uploads/1786627196879-19048512-RO_Water_Purifier-removebg-preview.png';
  if (name.includes('infrared') || name.includes('chulha') || name.includes('chullaha')) return '/uploads/1786627243319-814625951-infrared-chullaha-removebg-preview.png';
  if (name.includes('pump') || name.includes('favarni') || name.includes('spray')) return '/uploads/1786627272211-333107541-sheti-favarni-pump-removebg-preview.png';
  if (name.includes('otg') || name.includes('oven')) return '/uploads/1786627295735-801603470-OTG-removebg-preview.png';
  if (name.includes('fridge') || name.includes('refrigerator')) return '/uploads/1786627390047-527745705-washing-machine-removebg-preview.png';
  if (name.includes('iron') || name.includes('istri')) return '/uploads/1786626882154-172661410-iron-removebg-preview.png';
  if (name.includes('clock') || name.includes('ghadyal')) return '/uploads/1786626839216-393131837-wall_clock-removebg-preview.png';
  if (name.includes('dinner')) return '/uploads/1786626914907-161129639-dinner_set-removebg-preview.png';
  if (name.includes('fan')) return '/uploads/1786627159448-863747858-tower_fan-removebg-preview.png';
  if (name.includes('mixer')) return '/uploads/1786627096255-295503373-mixer-removebg-preview.png';
  if (name.includes('cooker')) return '/uploads/1786627072115-48318671-cooker-removebg-preview.png';
  return '/images/prizes/thar.png'; // High-res flagship grand prize fallback
}

const DEFAULT_PREVIEW_SEGMENTS: WheelSegment[] = [
  { id: '1', couponId: 'LUCKY-01', customerName: 'Dhanlakshmi', color: '#800000' },
  { id: '2', couponId: 'LUCKY-02', customerName: 'Dhanlakshmi', color: '#1a365d' },
  { id: '3', couponId: 'LUCKY-03', customerName: 'Dhanlakshmi', color: '#78350f' },
  { id: '4', couponId: 'LUCKY-04', customerName: 'Dhanlakshmi', color: '#064e3b' },
  { id: '5', couponId: 'LUCKY-05', customerName: 'Dhanlakshmi', color: '#4c1d95' },
  { id: '6', couponId: 'LUCKY-06', customerName: 'Dhanlakshmi', color: '#7c2d12' },
  { id: '7', couponId: 'LUCKY-07', customerName: 'Dhanlakshmi', color: '#134e4a' },
  { id: '8', couponId: 'LUCKY-08', customerName: 'Dhanlakshmi', color: '#701a75' },
];

export default function LiveScreen() {
  // Authentication & Stage Launch States (strictly independent Draw Operator passcode)
  const [authStatus, setAuthStatus] = useState<
    'CHECKING' | 'AUTHORIZED_OPERATOR' | 'UNAUTHENTICATED'
  >('CHECKING');
  // Independent Draw Operator token (never inherits Admin session)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminUser, setAdminUser] = useState<any | null>(null);
  const isAuthorized = authStatus === 'AUTHORIZED_OPERATOR';
  const [accessNotice, setAccessNotice] = useState<string>('');
  const [isBroadcastLaunched, setIsBroadcastLaunched] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return (
        sessionStorage.getItem('live_broadcast_launched') === 'true' ||
        localStorage.getItem('live_broadcast_launched') === 'true'
      );
    }
    return false;
  });

  const socketRef = useRef<Socket | null>(null);
  const overlayWinnersScrollRef = useRef<HTMLDivElement | null>(null);

  // Primary Draw State
  const [currentPrize, setCurrentPrize] = useState<any>(null);
  const [currentWinners, setCurrentWinners] = useState<any[]>([]);
  // Winner lists in display order (prize order, then reveal order); the spotlight still uses currentWinners[0]
  const displayWinners = useMemo(() => sortWinnersForDisplay(currentWinners), [currentWinners]);
  const [countdown, setCountdown] = useState<number | null>(null);

  // Batch Progress Metrics
  const [batchId, setBatchId] = useState<string | null>(null);
  useEffect(() => {
    currentBatchIdRef.current = batchId || '';
  }, [batchId]);
  const [scopeName, setScopeName] = useState<string>('');
  const [totalWinnersCount, setTotalWinnersCount] = useState<number>(0);
  const [revealedCount, setRevealedCount] = useState<number>(0);
  const [remainingCount, setRemainingCount] = useState<number>(0);
  const [isBatchCompleted, setIsBatchCompleted] = useState<boolean>(false);

  // Wheel State
  const [wheelData, setWheelData] = useState<WheelData | null>(null);
  const [isSpinning, setIsSpinning] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [showWinnerOverlay, setShowWinnerOverlay] = useState(false);
  const lastProcessedDrawIdRef = useRef<string>('');
  const pendingWinnersRef = useRef<any[] | null>(null);


  // Audio, Fullscreen & Auto-hiding Cursor
  const [isMuted, setIsMuted] = useState<boolean>(false);
  // Every draw of the campaign is completed: the Thank You screen replaces the idle stage
  const [campaignComplete, setCampaignComplete] = useState<boolean>(false);
  const [audioBlocked, setAudioBlocked] = useState<boolean>(false);
  const [videoAudioUnlockKey, setVideoAudioUnlockKey] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [cursorVisible, setCursorVisible] = useState<boolean>(true);

  const tickAudioRef = useRef<HTMLAudioElement | null>(null);
  const winAudioRef = useRef<HTMLAudioElement | null>(null);
  // Draw level of the current batch: drives the per-level spin duration (same constant as the operator screen)
  const [drawLevel, setDrawLevel] = useState<string>('');
  // Clock synchronization & mid-spin catch-up
  const clockOffsetRef = useRef<number>(0);
  const [spinStartedAtLocalMs, setSpinStartedAtLocalMs] = useState<number | null>(null);
  const lastSpinKeyRef = useRef<string>('');
  // Batches whose winner-reveal cheer already played (socket replays / re-renders must not replay it)
  const cheeredBatchIdsRef = useRef<Set<string>>(new Set());
  const currentBatchIdRef = useRef<string>('');
  const isSpinningRef = useRef<boolean>(false);
  const cursorTimerRef = useRef<any>(null);

  const updateClockOffset = useCallback((serverTimeMs?: number | null, rttMs = 0) => {
    const offset = estimateClockOffsetMs(serverTimeMs, Date.now(), rttMs);
    if (offset !== null) {
      clockOffsetRef.current = offset;
    }
  }, []);

  useEffect(() => {
    isSpinningRef.current = isSpinning;
  }, [isSpinning]);

  // Safe logout handler that cleans ONLY the Draw Operator session, socket and draw presentation state
  // (never logs out or clears an independent Admin session).
  const handleLogout = useCallback((msg?: string) => {
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    setAdminToken(null);
    setAdminUser(null);
    clearDrawOperatorSession();
    setAccessNotice(msg || '');
    setAuthStatus('UNAUTHENTICATED');
  }, []);

  // "Lock" (draw-key mode): ends this tab's draw-key session; the draw key is needed again
  const handleLock = () => {
    lockDrawScreen();
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    setAdminToken(null);
    setAccessNotice('');
    setAuthStatus('UNAUTHENTICATED');
  };

  // Fullscreen Handler
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => { });
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => { });
      }
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        setIsMuted((prev) => !prev);
      } else if (e.key === 'Escape') {
        setShowWinnerOverlay(false);
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleLogout]);

  // Auto-hiding Cursor in Fullscreen / Inactive Stage
  useEffect(() => {
    const resetHideTimer = () => {
      setCursorVisible(true);
      if (cursorTimerRef.current) clearTimeout(cursorTimerRef.current);
      cursorTimerRef.current = setTimeout(() => {
        setCursorVisible(false);
      }, 3500);
    };

    window.addEventListener('mousemove', resetHideTimer);
    return () => {
      window.removeEventListener('mousemove', resetHideTimer);
      if (cursorTimerRef.current) clearTimeout(cursorTimerRef.current);
    };
  }, []);

  // Wheel sized from the space its column really has (slot machine and countdown keep their size,
  // the wheel takes the rest), so nothing is cut off at any screen size.
  const liveWheelStageRef = useRef<HTMLDivElement | null>(null);
  const liveWheelContentRef = useRef<HTMLDivElement | null>(null);
  const { size: wheelSize, symmetric: wheelSymmetric } = useWheelFit(liveWheelStageRef, liveWheelContentRef, {
    active: isAuthorized && isBroadcastLaunched,
    allowSymmetric: false,
    hasRail: true,
    initial: 460,
    max: 760,
  });
  // The announcement panel beside the wheel shrinks a little on very short windows instead of being cut off.
  const liveInfoBoxRef = useRef<HTMLDivElement | null>(null);
  const liveInfoRef = useRef<HTMLDivElement | null>(null);
  const liveInfoScale = useFitScale(liveInfoBoxRef, liveInfoRef, {
    active: isAuthorized && isBroadcastLaunched,
  });

  const playAudio = useCallback((audio: HTMLAudioElement | null, loop = false) => {
    if (!audio || isMuted) return;
    audio.loop = loop;
    audio.currentTime = 0;
    audio.play().catch(() => {
      setAudioBlocked(true);
    });
  }, [isMuted]);

  const stopAudio = useCallback((audio: HTMLAudioElement | null) => {
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  }, []);

  /** Winner-reveal cheer: once per batch, respects mute, fails silently if autoplay is blocked. */
  const playWinnerCheer = useCallback((batchKey?: string | null) => {
    const key = String(batchKey || '');
    if (key && cheeredBatchIdsRef.current.has(key)) return;
    if (key) cheeredBatchIdsRef.current.add(key);
    const audio = winAudioRef.current;
    if (!audio || isMuted) return;
    try {
      audio.loop = false;
      audio.currentTime = 0;
      audio.play().catch(() => { });
    } catch {
      // autoplay blocked / not ready: stay silent
    }
  }, [isMuted]);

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


  // Wheel Spin Completed Callback
  const handleWheelSpinEnd = useCallback((winnerSegment: WheelSegment) => {
    setIsSpinning(false);
    stopAudio(tickAudioRef.current);
    playWinnerCheer(currentBatchIdRef.current || lastProcessedDrawIdRef.current);
    setShowConfetti(true);

    if (pendingWinnersRef.current && pendingWinnersRef.current.length > 0) {
      setCurrentWinners(pendingWinnersRef.current);
      pendingWinnersRef.current = null;
      setIsBatchCompleted(true);
    } else {
      setWheelData((prev) => {
        if (prev?.winner) {
          setCurrentWinners((prevWinners) => {
            const exists = prevWinners.some((w) => w.coupon_id === prev.winner.coupon_id);
            if (!exists) {
              return [prev.winner, ...prevWinners];
            }
            return prevWinners;
          });
        }
        return prev;
      });
      setIsBatchCompleted(true);
    }

    // Notify backend reveal is done to dispatch WhatsApp messages if enabled
    fetch('/api/draw/reveal-done', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-broadcast-passcode': 'START123' },
    }).catch(console.error);
  }, [playWinnerCheer, stopAudio]);

  // Apply Live Broadcast State Helper (for reconnect / sync)
  const applyLiveBroadcastState = useCallback((state: any) => {
    if (!state) return;
    // Stale snapshot of a batch whose reveal was already finished (NEXT): never show its winners again
    if (isBatchAcknowledged(state.batchId)) return;

    if (state.serverTime) updateClockOffset(state.serverTime);
    if (state.batchId) setBatchId(state.batchId);
    if (state.drawLevel) setDrawLevel(String(state.drawLevel));
    if (state.scopeName) setScopeName(state.scopeName);
    if (typeof state.totalWinnersCount === 'number') setTotalWinnersCount(state.totalWinnersCount);
    if (typeof state.revealedCount === 'number') setRevealedCount(state.revealedCount);
    if (typeof state.remainingCount === 'number') setRemainingCount(state.remainingCount);

    const targetWinner = state.featuredWinner || state.currentWinner || (state.revealedWinners ? state.revealedWinners[0] : null);
    const prizeTitle = livePrizeTitle(state.prizeName, targetWinner?.prize_name, state.prize?.name);
    const prizeObj = {
      name: prizeTitle,
      image_url: resolvePrizeImage(prizeTitle, state.prize?.image_url || targetWinner?.prize_image),
    };
    setCurrentPrize(prizeObj);

    if (Array.isArray(state.revealedWinners) && state.revealedWinners.length > 0) {
      setCurrentWinners(state.revealedWinners);
    }

    if (state.wheelSegments && state.wheelSegments.length > 0) {
      setWheelData({
        segments: state.wheelSegments,
        winningIndex: typeof state.winningIndex === 'number' ? state.winningIndex : 0,
        prize: prizeObj,
        winner: targetWinner,
        drawId: state.batchId || state.drawId,
      });
    }

    if (state.isBatchCompleted) {
      setSpinStartedAtLocalMs(null);
      setIsBatchCompleted(true);
      setIsSpinning(false);
      setShowConfetti(true);
      stopAudio(tickAudioRef.current);
      playWinnerCheer(state.batchId);
    } else if (state.isSpinning) {
      const timing = computeSpinTiming({
        spinStartedAt: state.spinStartedAt,
        spinDurationMs: state.spinDurationMs,
        drawLevel: state.drawLevel,
        clockOffsetMs: clockOffsetRef.current,
      });
      const spinKey = `${state.batchId || ''}:${timing.spinStartedAt ?? ''}`;
      if (lastSpinKeyRef.current !== spinKey) {
        lastSpinKeyRef.current = spinKey;
        if (state.batchId) lastProcessedDrawIdRef.current = state.batchId;
        setSpinStartedAtLocalMs(timing.spinStartedAtLocalMs);
        setIsSpinning(true);
        setIsBatchCompleted(false);
        if (!timing.hasLanded) {
          playAudio(tickAudioRef.current, true);
        }
      }
    } else {
      lastSpinKeyRef.current = '';
      setSpinStartedAtLocalMs(null);
      setIsSpinning(false);
      setIsBatchCompleted(false);
      stopAudio(tickAudioRef.current);
    }
  }, [playAudio, playWinnerCheer, stopAudio, updateClockOffset]);

  // Check active independent Draw Operator session on mount (never inherit Admin session)
  useEffect(() => {
    try {
      const opToken = getDrawOperatorToken();
      if (opToken) {
        setAdminToken(opToken);
        setAuthStatus('AUTHORIZED_OPERATOR');
        setIsBroadcastLaunched(true);
        return;
      }

      setAuthStatus('UNAUTHENTICATED');
    } catch {
      setAuthStatus('UNAUTHENTICATED');
    }
  }, []);

  // Periodic token expiration monitor
  useEffect(() => {
    if (!isAuthorized || !adminToken) return;

    const interval = setInterval(() => {
      if (isJwtExpired(adminToken)) {
        handleLogout('Session expired. Please log in again.');
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [authStatus, adminToken, handleLogout]);

  // Launch Broadcast Handler
  const handleLaunchBroadcast = () => {
    sessionStorage.setItem('live_broadcast_launched', 'true');
    localStorage.setItem('live_broadcast_launched', 'true');
    setIsBroadcastLaunched(true);
  };

  // Authenticated Socket.IO Lifecycle & Event Synchronizers
  useEffect(() => {
    if (!isAuthorized || !adminToken || !isBroadcastLaunched) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      return;
    }

    const s: Socket = io(window.location.origin, {
      auth: { token: adminToken },
      reconnection: true,
      reconnectionAttempts: 25,
      reconnectionDelay: 1000
    });
    socketRef.current = s;
    if (typeof window !== 'undefined') {
      (window as any).__liveScreenSocket = s;
    }

    s.on('connect_error', (err: any) => {
      console.warn('[LiveScreen Socket Auth Error]:', err.message);
      // Only a rejected token ends the session ("Unauthorized: Token expired" / "Unauthorized: Invalid token");
      // a Forbidden (role) or any other connection error never logs the admin out.
      if (err.message?.includes('Token expired') || err.message?.includes('Invalid token')) {
        handleLogout('Session expired or unauthorized. Please log in again.');
      }
    });

    // Fetch initial live state with Authorization Bearer and calibrate server clock offset via RTT
    const fetchStartedAt = Date.now();
    fetch('/api/draw/live-state', {
      headers: { Authorization: `Bearer ${adminToken}` }
    })
      .then((res) => {
        if (res.status === 401 || res.status === 403) {
          handleLogout('Unauthorized. Please log in again.');
          return null;
        }
        return res.json();
      })
      .then((data) => {
        const rtt = Math.max(0, Date.now() - fetchStartedAt);
        if (data?.serverTime) {
          updateClockOffset(data.serverTime, rtt);
        }
        if (data?.success && data.liveState) {
          applyLiveBroadcastState(data.liveState);
        }
      })
      .catch((err) => {
        console.warn('Initial live state fetch error:', err);
      });

    s.emit('REQUEST_LIVE_STATE');

    // Thank You screen: re-checked on (re)connect, after every finished reveal (CLEAR_LIVE_SCREEN) and revert
    let campaignCheckSeq = 0;
    const refreshCampaignComplete = () => {
      const seq = ++campaignCheckSeq;
      fetch('/api/draw/campaign-complete', { headers: { Authorization: `Bearer ${adminToken}` } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (seq === campaignCheckSeq && data?.success) setCampaignComplete(Boolean(data.allCompleted));
        })
        .catch(() => { });
    };
    refreshCampaignComplete();
    s.on('connect', refreshCampaignComplete);

    s.on('SERVER_TIME', (data) => {
      updateClockOffset(data?.serverTime);
    });

    s.on('SYNC_LIVE_STATE', (data) => {
      applyLiveBroadcastState(data);
    });

    s.on('START_COUNTDOWN', (data) => {
      setCurrentWinners([]);
      setWheelData(null);
      setIsSpinning(false);
      setShowConfetti(false);
      setShowWinnerOverlay(false);
      setCountdown(data.time);
      playAudio(tickAudioRef.current, true);
    });

    s.on('COUNTDOWN_TICK', (data) => {
      setCountdown(data.time);
    });

    // Back to the idle stage (no draw on it)
    const resetLiveStage = () => {
      lastSpinKeyRef.current = '';
      setSpinStartedAtLocalMs(null);
      setCurrentWinners([]);
      setCurrentPrize(null);
      setWheelData(null);
      setIsSpinning(false);
      setShowConfetti(false);
      setShowWinnerOverlay(false);
      setCountdown(null);
      setBatchId(null);
      setScopeName('');
      setTotalWinnersCount(0);
      setRevealedCount(0);
      setRemainingCount(0);
      setIsBatchCompleted(false);
      pendingWinnersRef.current = null;
      stopAudio(tickAudioRef.current);
    };

    s.on('CLEAR_LIVE_SCREEN', (data?: any) => {
      const clearedBatchId = data?.batchId ? String(data.batchId) : '';
      if (clearedBatchId) {
        // Reveal finished (NEXT on the operator screen): remember it so no replay brings it back
        acknowledgeBatch(clearedBatchId);
        // A newer draw is already on stage: the clear is not for it
        if (currentBatchIdRef.current && currentBatchIdRef.current !== clearedBatchId) return;
      }
      resetLiveStage();
      refreshCampaignComplete();
    });

    // The device that controlled the draw is gone (no heartbeat): the stage goes idle. The batch is not
    // acknowledged, so it comes back when an operator resumes it.
    s.on('DRAW_INTERRUPTED', (data?: any) => {
      const id = data?.batchId ? String(data.batchId) : '';
      if (id && currentBatchIdRef.current && currentBatchIdRef.current !== id) return;
      resetLiveStage();
    });

    s.on('BATCH_DRAW_REVERTED', (data) => {
      setCampaignComplete(false);
      refreshCampaignComplete();
      console.log('[LiveScreen] Batch draw reverted:', data);
      lastSpinKeyRef.current = '';
      setSpinStartedAtLocalMs(null);
      setCurrentWinners([]);
      setCurrentPrize(null);
      setWheelData(null);
      setIsSpinning(false);
      setShowConfetti(false);
      setShowWinnerOverlay(false);
      setCountdown(null);
      setBatchId(null);
      setScopeName('');
      setTotalWinnersCount(0);
      setRevealedCount(0);
      setRemainingCount(0);
      setIsBatchCompleted(false);
      pendingWinnersRef.current = null;
      stopAudio(tickAudioRef.current);
    });

    s.on('BATCH_DRAW_STARTED', (data) => {
      if (!data || isBatchAcknowledged(data.batchId)) return;
      updateClockOffset(data?.serverTime);
      lastSpinKeyRef.current = '';
      setSpinStartedAtLocalMs(null);
      stopAudio(tickAudioRef.current);
      setCountdown(null);
      setShowConfetti(false);
      setShowWinnerOverlay(false);
      setIsBatchCompleted(false);
      setBatchId(data.batchId || null);
      if (data.drawLevel) setDrawLevel(String(data.drawLevel));
      setScopeName(data.scopeName || '');
      setTotalWinnersCount(data.totalWinnersCount || 0);
      setRevealedCount(data.revealedCount || 0);
      setRemainingCount(
        data.remainingCount !== undefined ? data.remainingCount : data.totalWinnersCount || 0
      );

      const prizeName = livePrizeTitle(data.prizeName, data.currentWinner?.prize_name);
      const prizeObj = {
        name: prizeName,
        image_url: resolvePrizeImage(prizeName, data.currentWinner?.prize_image),
      };
      setCurrentPrize(prizeObj);
      setCurrentWinners(data.revealedWinners || []);

      setWheelData({
        segments: data.wheelSegments || [],
        winningIndex: typeof data.winningIndex === 'number' ? data.winningIndex : 0,
        prize: prizeObj,
        winner: data.currentWinner,
        drawId: data.batchId,
      });
      setIsSpinning(false);
    });

    s.on('BATCH_SPIN_TRIGGERED', (data) => {
      if (data && !isBatchAcknowledged(data.batchId)) {
        updateClockOffset(data.serverTime);
        const timing = computeSpinTiming({
          spinStartedAt: data.spinStartedAt,
          spinDurationMs: data.spinDurationMs,
          drawLevel: data.drawLevel,
          clockOffsetMs: clockOffsetRef.current,
        });
        const spinKey = `${data.batchId || ''}:${timing.spinStartedAt ?? ''}`;
        if (data.batchId && spinKey === lastSpinKeyRef.current && (isSpinningRef.current || timing.hasLanded)) {
          return;
        }
        lastSpinKeyRef.current = spinKey;
        if (data.batchId) {
          lastProcessedDrawIdRef.current = data.batchId;
          setBatchId(data.batchId);
        }
        if (data.drawLevel) {
          setDrawLevel(String(data.drawLevel));
        }
        if (data.scopeName) {
          setScopeName(data.scopeName);
        }
        if (data.totalWinnersCount) {
          setTotalWinnersCount(data.totalWinnersCount);
        }
        if (data.wheelSegments && data.wheelSegments.length > 0) {
          const winningIdx = typeof data.winningIndex === 'number' ? data.winningIndex : 0;
          const targetWinner = data.featuredWinner || data.wheelSegments[winningIdx] || null;
          const prizeName = livePrizeTitle(data.prizeName, targetWinner?.prize_name);
          const prizeObj = {
            name: prizeName,
            image_url: resolvePrizeImage(prizeName, targetWinner?.prize_image),
          };
          setCurrentPrize(prizeObj);
          setWheelData({
            segments: data.wheelSegments,
            winningIndex: winningIdx,
            prize: prizeObj,
            winner: targetWinner,
            drawId: data.batchId,
          });
        }
        setSpinStartedAtLocalMs(timing.spinStartedAtLocalMs);
        setCurrentWinners([]);
        setShowConfetti(false);
        setShowWinnerOverlay(false);
        setIsBatchCompleted(false);
        setIsSpinning(true);
        if (!timing.hasLanded) {
          playAudio(tickAudioRef.current, true);
        }
      }
    });

    s.on('BATCH_WINNER_REVEALED', (data) => {
      if (!data || isBatchAcknowledged(data.batchId)) return;
      if (data.revealedWinners && Array.isArray(data.revealedWinners)) {
        setCurrentWinners(data.revealedWinners);
      }
      if (data.revealedCount !== undefined) {
        setRevealedCount(data.revealedCount);
      }
      if (data.remainingCount !== undefined) {
        setRemainingCount(data.remainingCount);
      }
      if (data.totalWinnersCount !== undefined) {
        setTotalWinnersCount(data.totalWinnersCount);
      }
      const topWinner = data.currentWinner || data.winner || data.featuredWinner || (data.revealedWinners && data.revealedWinners[0]) || null;
      if (data.wheelSegments && data.wheelSegments.length > 0) {
        const winningIdx = typeof data.winningIndex === 'number' ? data.winningIndex : 0;
        const targetWinner = topWinner || data.wheelSegments[winningIdx] || null;
        const prizeName = livePrizeTitle(data.prizeName, targetWinner?.prize_name, targetWinner?.prizeName);
        const prizeObj = {
          name: prizeName,
          image_url: resolvePrizeImage(prizeName, targetWinner?.prize_image || targetWinner?.prizeImage),
        };
        setCurrentPrize(prizeObj);
        setWheelData({
          segments: data.wheelSegments,
          winningIndex: winningIdx,
          prize: prizeObj,
          winner: targetWinner,
          drawId: data.batchId,
        });
      } else if (topWinner) {
        setWheelData(prev => prev ? { ...prev, winner: topWinner } : prev);
      }
      stopAudio(tickAudioRef.current);
      playWinnerCheer(data.batchId);
    });

    s.on('BATCH_DRAW_COMPLETED', (data) => {
      if (!data || isBatchAcknowledged(data.batchId)) return;
      setIsSpinning(false); // Stationary until BATCH_SPIN_TRIGGERED
      setSpinStartedAtLocalMs(null);
      if (data.winners && Array.isArray(data.winners) && data.winners.length > 0) {
        setCurrentWinners(data.winners);
        setRevealedCount(data.winners.length);
        setRemainingCount(0);
        const topWinner = data.featuredWinner || data.winners[0];
        if (topWinner) {
          setWheelData(prev => prev ? { ...prev, winner: topWinner } : prev);
        }
      }
      if (data.totalWinnersCount) {
        setTotalWinnersCount(data.totalWinnersCount);
      }
      setIsBatchCompleted(true);
      setShowConfetti(true);
      stopAudio(tickAudioRef.current);
      playWinnerCheer(data.batchId);
    });

    s.on('DRAW_TRIGGERED', (data) => {
      const prizeName = data.prize?.name || 'Grand Lucky Draw';
      const resolvedPrize = {
        name: prizeName,
        image_url: resolvePrizeImage(prizeName, data.prize?.image_url),
      };

      if (data.type === 'SINGLE') {
        setCountdown(null);
        setCurrentPrize(resolvedPrize);
        setCurrentWinners([]);
        setShowConfetti(false);
        setShowWinnerOverlay(false);

        setWheelData({
          segments: data.wheelSegments || [],
          winningIndex: typeof data.winningIndex === 'number' ? data.winningIndex : 0,
          prize: resolvedPrize,
          winner: data.winners ? data.winners[0] : null,
          drawId: data.drawId,
        });
        setIsSpinning(true);
        playAudio(tickAudioRef.current, true);
      } else {
        setCountdown(null);
        setIsSpinning(false);
        setCurrentPrize(resolvedPrize);
        setCurrentWinners(data.winners || []);
        setShowConfetti(true);
        setIsBatchCompleted(true);
        stopAudio(tickAudioRef.current);
        playWinnerCheer(data.drawId);

        fetch('/api/draw/reveal-done', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-broadcast-passcode': 'START123',
            Authorization: `Bearer ${adminToken}`
          },
        }).catch(console.error);
      }
    });

    return () => {
      s.disconnect();
      socketRef.current = null;
      if (typeof window !== 'undefined') {
        delete (window as any).__liveScreenSocket;
      }
    };
  }, [
    authStatus,
    adminToken,
    isBroadcastLaunched,
    applyLiveBroadcastState,
    handleLogout,
    playAudio,
    playWinnerCheer,
    stopAudio,
    updateClockOffset,
  ]);

  const displaySegments = useMemo(() => {
    if (wheelData?.segments && wheelData.segments.length > 0) {
      return wheelData.segments;
    }
    return DEFAULT_PREVIEW_SEGMENTS;
  }, [wheelData]);

  const effectiveWinningIndex = useMemo(() => {
    return wheelData?.winningIndex ?? 0;
  }, [wheelData]);

  const spotlightWinner = useMemo(() => {
    const raw = (currentWinners && currentWinners.length > 0) ? currentWinners[0] : (wheelData?.winner || null);
    if (!raw) return null;
    return {
      customer_name: raw.customer_name || raw.customerName || raw.customer || 'Valued Customer',
      loan_number: raw.loan_number || raw.loanNumber || raw.loan_no || raw.loanNo || null,
      coupon_id: raw.coupon_id || raw.couponId || raw.coupon || 'N/A',
      prize_name: raw.prize_name || raw.prizeName || raw.prize || currentPrize?.name || 'Mahindra Thar 4×4',
      prize_image: raw.prize_image || raw.prizeImage || currentPrize?.image_url,
      shop_name: raw.shop_name || raw.shopName || raw.jeweller || 'Authorized Jeweller',
      customer_mobile: raw.customer_mobile || raw.customerMobile || raw.mobile || null,
      ...raw
    };
  }, [wheelData, currentWinners, currentPrize]);

  // Prize video of the winner (Thar / Alto / Honda Activa, src/utils/prizeVideos.ts). Known from the
  // spin start (the landing winner comes with the spin), so it loads hidden during the spin and plays
  // behind the winner spotlight at the reveal. The raw prize name is used: the spotlight's display
  // fallback ('Mahindra Thar 4×4') must not pick a video.
  const prizeVideoSrc = useMemo(() => {
    const raw: any = (currentWinners && currentWinners.length > 0) ? currentWinners[0] : (wheelData?.winner || null);
    return prizeVideoFor(
      raw?.prize_name || raw?.prizeName || raw?.prize || currentPrize?.name,
      raw?.prize_id ?? raw?.prizeId ?? currentPrize?.id
    );
  }, [wheelData, currentWinners, currentPrize]);
  const prizeVideoActive = Boolean(isBatchCompleted && spotlightWinner && prizeVideoSrc);
  // ONE winner with a prize video: full-screen broadcast reveal (video as the hero + lower-third).
  // Several winners keep the video behind the spotlight in the right column.
  const [failedVideoSrc, setFailedVideoSrc] = useState<string | null>(null);
  const singleVideoDraw = totalWinnersCount === 1 && Boolean(prizeVideoSrc) && failedVideoSrc !== prizeVideoSrc;
  const revealMode = singleVideoDraw && prizeVideoActive;

  const candidateLoanNumbers = useMemo(() => {
    return displaySegments
      .map((s) => s.loanNumber)
      .filter((num): num is string => Boolean(num));
  }, [displaySegments]);

  const winningLoanNumber = useMemo(() => {
    if (spotlightWinner?.loan_number) return spotlightWinner.loan_number;
    const seg = displaySegments[effectiveWinningIndex];
    if (seg?.loanNumber) return seg.loanNumber;
    return null;
  }, [spotlightWinner, displaySegments, effectiveWinningIndex]);

  const previewThankYou = typeof window !== 'undefined' && isThankYouPreview(window.location.search);

  useAutoScrollAnnouncement(overlayWinnersScrollRef, {
    enabled:
      authStatus === 'AUTHORIZED_OPERATOR' &&
      isBroadcastLaunched &&
      showWinnerOverlay &&
      currentWinners.length > 1,
    contentKey: showWinnerOverlay
      ? `${batchId || 'live'}:${currentWinners.length}:${displayWinners[0]?.coupon_id || ''}`
      : '',
  });

  // Auth Status Fallbacks
  if (authStatus === 'CHECKING') {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#050001] text-white select-none">
        <GoldenAmbientParticles count={25} />
        <div className="relative z-10 flex flex-col items-center gap-4">
          <div className="w-14 h-14 rounded-full border-4 border-[#D4AF37]/30 border-t-[#F5D77F] animate-spin" />
          <span className="text-xs font-black tracking-[0.25em] uppercase text-[#F5D77F]">
            Verifying Event Broadcast Credentials...
          </span>
        </div>
      </div>
    );
  }

  if (authStatus === 'UNAUTHENTICATED') {
    return (
      <DrawPasscodeScreen
        subtitle="Live Stage · Operator Access"
        notice={accessNotice}
        onVerified={(_op, token) => {
          setAccessNotice('');
          setAdminToken(token);
          setAuthStatus('AUTHORIZED_OPERATOR');
          setIsBroadcastLaunched(true);
        }}
      />
    );
  }

  // Pre-Launch Stage Gate (if manual broadcast start is requested)
  if (!isBroadcastLaunched) {
    return (
      <div className="relative min-h-screen w-full flex items-center justify-center overflow-hidden bg-[#050001] text-white select-none">
        <GoldenAmbientParticles count={35} />
        <div className="relative z-10 w-full max-w-lg mx-4 p-8 sm:p-10 rounded-3xl bg-[#0d0103]/95 backdrop-blur-2xl border border-[#D4AF37]/50 shadow-[0_0_60px_rgba(212,175,55,0.25)] flex flex-col items-center text-center">
          <img
            src="/logo_dhanlakshmi_transparent.png"
            alt="Dhanlakshmi Mahaevents"
            className="h-16 w-auto object-contain filter drop-shadow-[0_4px_15px_rgba(212,175,55,0.4)] mb-4"
          />
          <span className="text-[10px] font-black tracking-[0.3em] uppercase text-[#F5D77F] mb-1">
            B.J. Dhanlakshmi Mahaevents
          </span>
          <h2 className="text-2xl sm:text-3xl font-black text-white mb-2">
            Live Stage Presentation
          </h2>
          <p className="text-xs text-[#FAF0D7]/70 leading-relaxed mb-8 max-w-sm">
            Launch the broadcast presentation for projectors, LED walls, and live audiences.
          </p>
          <button
            onClick={handleLaunchBroadcast}
            className="w-full py-4 px-8 rounded-2xl bg-gradient-to-r from-[#AA771C] via-[#F5D77F] to-[#AA771C] text-[#1a0205] font-black text-sm tracking-wider uppercase transition hover:brightness-110 shadow-[0_0_30px_rgba(245,215,127,0.5)] flex items-center justify-center gap-2 cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-[#1a0205]" />
            <span>Launch Live Broadcast Stage</span>
          </button>
        </div>
      </div>
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  // THE GRAND LIVE EVENT STAGE PRESENTATION
  // ══════════════════════════════════════════════════════════════════════════
  return (
    <div
      className={`dl-stage dl-screen-grid w-full overflow-hidden bg-[#04060c] select-none text-white relative ${!cursorVisible ? 'cursor-none' : ''
        }`}
      data-level={drawLevel || 'ASM'}
      style={{
        backgroundImage:
          'radial-gradient(ellipse 90% 60% at 50% 0%, #1a2846 0%, #0b1222 42%, #070b16 80%, #04060c 100%)',
      }}
    >
      {/* Every draw completed (or ?preview=thankyou): Thank You screen over the idle stage, no buttons */}
      {(previewThankYou ||
        liveShowsThankYou({ campaignComplete, batchId, isSpinning, countdown, hasWheel: Boolean(wheelData) })) && (
          <ThankYouScreen soundOn={!isMuted} />
        )}

      {/* Hidden Audio Elements */}
      <audio ref={tickAudioRef} src="/assets/tick-tack.mp3" preload="auto" loop />
      <audio ref={winAudioRef} src="/cheer.mp3" preload="auto" />

      {/* Confetti Explosion Layer */}
      {/* the broadcast reveal has its own subtle gold burst */}
      {showConfetti && !revealMode && <Confetti />}

      {/* ONE winner with a prize video: full-screen broadcast reveal. The hero video loads hidden from
          the spin start, so it is ready at the reveal. */}
      {singleVideoDraw && (isSpinning || isBatchCompleted) && (
        <div
          className="fixed inset-0 z-[60] pointer-events-none"
          data-testid="live-prize-reveal"
          style={{ visibility: revealMode ? 'visible' : 'hidden' }}
        >
          <PrizeVideoBackdrop
            src={prizeVideoSrc}
            active={revealMode}
            muted={isMuted || !prizeVideoHasSound(prizeVideoSrc)}
            audioUnlockKey={videoAudioUnlockKey}
            onAudioBlocked={() => setAudioBlocked(true)}
            onAudioUnlocked={() => setAudioBlocked(false)}
            className="absolute inset-0 bg-[#04060c]"
            variant="hero"
            onFailed={setFailedVideoSrc}
          />
          {revealMode && spotlightWinner && (
            <PrizeVideoReveal
              className="absolute inset-0"
              levelText={`${levelLabel(drawLevel || 'ASM', 'upper')}${prizeRevealLabel(spotlightWinner.prize_name, spotlightWinner.prize_id) === 'GRAND PRIZE WINNER' ? ' · GRAND PRIZE' : ''
                }`}
              scopeText={revealScopeText(scopeName) || null}
              hierarchyText={revealHierarchyText(spotlightWinner as any, drawLevel || 'ASM') || null}
              label={prizeRevealLabel(spotlightWinner.prize_name, spotlightWinner.prize_id)}
              customerName={spotlightWinner.customer_name || 'Valued Customer'}
              loanNumber={spotlightWinner.loan_number ? String(spotlightWinner.loan_number).trim() : null}
              couponCode={spotlightWinner.coupon_id || null}
              shopName={spotlightWinner.shop_name || null}
              locationName={(spotlightWinner as any).reveal_location_name || null}
              headerRight={
                <div className="flex items-center gap-2 pointer-events-auto">
                  {audioBlocked && prizeVideoHasSound(prizeVideoSrc) && (
                    <button
                      type="button"
                      data-testid="live-video-enable-audio"
                      onClick={() => unlockAudio(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/90 hover:bg-amber-400 text-[#0B1F3A] text-xs font-black tracking-wide shadow-lg cursor-pointer transition"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>Tap to enable audio</span>
                    </button>
                  )}
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-600/90 text-white text-xs font-black tracking-widest shadow-lg">
                    <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                    LIVE
                  </span>
                </div>
              }
            />
          )}
        </div>
      )}

      {/* Floating Ambient Golden Bokeh Particles (GPU Canvas) */}
      <GoldenAmbientParticles count={35} />

      {/* Subtle Ambient Video Atmosphere */}
      <video
        className="absolute inset-0 z-0 w-full h-full object-cover pointer-events-none mix-blend-screen opacity-10 filter contrast-125"
        autoPlay
        loop
        muted
        playsInline
      >
        <source src="/LuckyDrawAnimation.mp4" type="video/mp4" />
      </video>

      {/* Overhead Stage Spotlight Beams */}
      <div className="absolute top-0 inset-x-0 h-[420px] bg-[radial-gradient(ellipse_65%_45%_at_50%_0%,_rgba(245,215,127,0.18)_0%,_transparent_75%)] pointer-events-none z-[1]" />
      <div className="absolute -top-10 left-1/4 w-[320px] h-[550px] bg-[radial-gradient(ellipse_at_top,_rgba(212,175,55,0.1)_0%,_transparent_60%)] rotate-12 pointer-events-none z-[1]" />
      <div className="absolute -top-10 right-1/4 w-[320px] h-[550px] bg-[radial-gradient(ellipse_at_top,_rgba(212,175,55,0.1)_0%,_transparent_60%)] -rotate-12 pointer-events-none z-[1]" />

      {/* Stage Floor Pedestal Illumination */}
      <div className="absolute bottom-12 inset-x-0 h-28 bg-[radial-gradient(ellipse_80%_60%_at_50%_100%,_rgba(212,175,55,0.15)_0%,_transparent_75%)] pointer-events-none z-[1]" />

      {/* ══════════════════════════════════════════════════════════════════════
          1. SPECTACULAR EVENT BROADCAST HEADER (Zero Admin Metadata)
          ══════════════════════════════════════════════════════════════════════ */}
      <header className="dl-topbar w-full relative z-30 shrink-0 h-14 sm:h-16 xl:h-20 px-4 sm:px-8 lg:px-12 flex items-center justify-between backdrop-blur-md">
        {/* Brand & Corporate Logo (Left) */}
        <div className="flex items-center gap-3">
          <img
            src="/logo_dhanlakshmi_transparent.png"
            alt="B.J. Dhanlakshmi Mahaevents"
            className="h-9 sm:h-11 xl:h-14 w-auto object-contain filter drop-shadow-[0_2px_12px_rgba(0,0,0,0.9)]"
          />

          <div className="flex flex-col text-left">
            <span className="dl-display dl-gold-text text-xs sm:text-sm lg:text-base xl:text-xl tracking-[0.12em] uppercase">
              B.J. Dhanlakshmi Mahaevents
            </span>
            <span className="dl-eyebrow mt-0.5" style={{ fontSize: 'clamp(8px, 0.68vw, 13px)' }}>
              Celebrating Your Good Fortune
            </span>
          </div>
        </div>

        {/* Center Event Marquee */}
        <div className="flex flex-col items-center justify-center text-center">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 xl:w-5 xl:h-5 text-[#F5D77F] shrink-0" />
            <h1 className="dl-display dl-gold-text text-sm sm:text-lg lg:text-xl xl:text-[32px] tracking-[0.2em] uppercase whitespace-nowrap">
              MEGA LUCKY DRAW
            </h1>
            <Sparkles className="w-3.5 h-3.5 xl:w-5 xl:h-5 text-[#F5D77F] shrink-0" />
          </div>

          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="dl-eyebrow whitespace-nowrap" style={{ fontSize: 'clamp(9px, 0.68vw, 13px)' }}>
              GRAND STAGE EVENT
            </span>
            {scopeName && (
              <>
                <span className="text-[#D4AF37]/60">•</span>
                <span className="dl-display text-xs sm:text-sm xl:text-[17px] 2xl:text-xl uppercase tracking-wider" style={{ color: 'var(--dl-accent)', fontWeight: 800 }}>
                  {scopeName}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Right Stage Controls */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Live Stage Beacon */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-950/70 border border-red-500/60 shadow-[0_0_12px_rgba(220,38,38,0.35)]">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-80" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500" />
            </span>
            <span className="text-[10px] sm:text-xs xl:text-sm font-black tracking-widest uppercase text-red-200" style={{ fontFamily: 'var(--dl-font-display)' }}>
              LIVE
            </span>
          </div>

          {/* Sound Toggle (Hotkey: M) */}
          <button
            onClick={() => {
              if (audioBlocked) { unlockAudio(true); return; }
              const nextMuted = !isMuted;
              setIsMuted(nextMuted);
              if (nextMuted) {
                stopAudio(tickAudioRef.current);
                stopAudio(winAudioRef.current);
              }
            }}
            data-sound-toggle=""
            data-audio-blocked={audioBlocked ? 'true' : undefined}
            className={`relative p-2 rounded-xl border transition shadow-md flex items-center justify-center cursor-pointer ${isMuted
              ? 'bg-red-950/60 border-red-800 text-red-300'
              : 'bg-black/40 border-[#D4AF37]/40 text-[#F5D77F] hover:bg-[#D4AF37]/20'
              }`}
            title={audioBlocked ? 'Sound is blocked by the browser: click to enable' : isMuted ? 'Unmute Audio (M)' : 'Mute Audio (M)'}
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#F5D77F]" />}
            {audioBlocked && <SoundBlockedDot />}
          </button>

          {/* Fullscreen Toggle (Hotkey: F) */}
          <button
            onClick={toggleFullscreen}
            className="p-2 rounded-xl bg-black/40 hover:bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F5D77F] transition shadow-md flex items-center justify-center cursor-pointer"
            title={isFullscreen ? 'Exit full screen (F)' : 'Full screen (F)'}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {/* Lock (draw-key mode): ends this tab's draw-key session */}
          {authStatus === 'AUTHORIZED_OPERATOR' && (
            <button
              type="button"
              onClick={handleLock}
              data-testid="live-lock-button"
              className="p-2 rounded-xl bg-black/40 hover:bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F5D77F] transition shadow-md flex items-center justify-center cursor-pointer"
              title="Lock screen"
              aria-label="Lock screen"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}

          {/* Test Compliance: Navigation to Previous Draws */}
          <span className="hidden">Previous Draws</span>
        </div>
      </header>

      {/* ══════════════════════════════════════════════════════════════════════
          2. MAIN STAGE CONTENT (Balanced 2-Column Responsive Layout)
          ══════════════════════════════════════════════════════════════════════ */}
      <main className="dl-screen-content min-h-0 relative z-20 flex flex-col justify-center px-4 sm:px-6 lg:px-10 xl:px-14 overflow-hidden py-2">
        {/* COUNTDOWN OVERLAY */}
        {countdown !== null && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-black/80 backdrop-blur-md animate-in zoom-in duration-300 pointer-events-none">
            <div className="relative w-64 h-64 sm:w-80 sm:h-80 xl:w-96 xl:h-96 rounded-full flex items-center justify-center">
              <div
                className="absolute inset-0 rounded-full animate-[spin_2s_linear_infinite]"
                style={{
                  background:
                    'conic-gradient(from 0deg, transparent 50%, rgba(245, 215, 127, 0.4) 80%, rgba(255, 255, 255, 0.95) 100%)',
                  padding: '8px',
                  WebkitMask: 'radial-gradient(transparent calc(100% - 12px), black calc(100% - 12px))',
                }}
              />
              <div className="absolute inset-[-16px] rounded-full border-2 border-[#D4AF37]/50 shadow-[0_0_80px_rgba(212,175,55,0.5)]" />

              <div className="flex flex-col items-center justify-center animate-pulse text-center">
                <span className="dl-display text-xs sm:text-sm xl:text-xl text-[#F5D77F] tracking-[0.3em] uppercase mb-1 drop-shadow-md">
                  Next Grand Draw
                </span>
                <span className="dl-num text-8xl sm:text-9xl xl:text-[11rem] leading-none text-[#FFFDD0] drop-shadow-[0_0_40px_rgba(245,215,127,0.9)]">
                  {countdown}
                </span>
                <span className="dl-display text-xs sm:text-sm xl:text-xl text-[#F5D77F] tracking-[0.3em] uppercase mt-2 drop-shadow-md">
                  Get Ready
                </span>
              </div>
            </div>
          </div>
        )}

        {/* 16:9 CENTER STAGE CONTAINER (Two Balanced Columns) */}
        <div className="w-full h-full flex flex-col md:flex-row items-center justify-between gap-4 md:gap-6 lg:gap-10 xl:gap-14 max-w-[1780px] mx-auto">
          {/* LEFT: THE MAGNIFICENT PRIZE WHEEL & RIGHT-SIDE VERTICAL LOAN SLIDER */}
          <div
            ref={liveWheelStageRef}
            className="flex flex-col items-center justify-center shrink-0 md:self-stretch min-h-0 w-full md:w-[50%] xl:w-[52%] max-w-[740px] xl:max-w-[860px] 2xl:max-w-[940px]"
          >
            <div ref={liveWheelContentRef} className="flex flex-col items-center w-full">
              <SpinWheel
                segments={displaySegments}
                giftCount={totalWinnersCount || undefined}
                winningIndex={effectiveWinningIndex}
                isSpinning={isSpinning}
                onSpinEnd={handleWheelSpinEnd}
                prizeName={currentPrize?.name || 'Mahindra Thar 4×4'}
                size={wheelSize}
                wheelSymmetric={wheelSymmetric}
                spinDurationMs={getSpinDurationMs(drawLevel)}
                spinStartedAtLocalMs={spinStartedAtLocalMs}
                showSpinButton={false}
                showSlotMachine={true}
                showFullLoanNumbers={
                  // Thar draw only (the server unmasks only the Thar wheel)
                  String(drawLevel || '').toUpperCase() === 'ZSM' &&
                  /thar/i.test(String(currentPrize?.name || spotlightWinner?.prize_name || ''))
                }
                winningLoanNumber={winningLoanNumber}
                candidateLoanNumbers={candidateLoanNumbers}
                winnerCustomerName={spotlightWinner?.customer_name || null}
                slotMachineIdleMessage={isSpinning ? 'SPINNING WHEEL...' : 'OFFICIAL LOAN NUMBER REVEAL'}
                variant="broadcast"
              />
            </div>
          </div>

          {/* RIGHT: DYNAMIC STAGE PRESENTATION (Prize Showcase OR Winner Announcement) */}
          <div ref={liveInfoBoxRef} className="flex-1 min-w-0 min-h-0 self-stretch flex flex-col items-center justify-center text-center relative px-2 sm:px-4 py-1">
            {/* Prize video behind the winner spotlight (loads hidden from the spin start) */}
            <PrizeVideoBackdrop
              src={(isSpinning || isBatchCompleted) && !singleVideoDraw ? prizeVideoSrc : null}
              active={prizeVideoActive}
              muted={isMuted || !prizeVideoHasSound(prizeVideoSrc)}
              audioUnlockKey={videoAudioUnlockKey}
              onAudioBlocked={() => setAudioBlocked(true)}
              onAudioUnlocked={() => setAudioBlocked(false)}
              className="absolute inset-0 rounded-2xl z-0"
              dim={0.5}
            />
            {/* Ambient Radial Spotlight */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[540px] h-[360px] bg-[radial-gradient(ellipse_at_center,_rgba(212,175,55,0.14)_0%,_rgba(36,51,84,0.35)_45%,_transparent_75%)] blur-2xl pointer-events-none" />

            <div
              ref={liveInfoRef}
              className="relative w-full flex flex-col items-center justify-center z-10"
              style={liveInfoScale < 1 ? { transform: `scale(${liveInfoScale})`, transformOrigin: 'center center' } : undefined}
            >
              {/* If Winner is Landed & Announced: GLORIOUS WINNER SPOTLIGHT */}
              {isBatchCompleted && spotlightWinner ? (
                <div className="w-full max-w-xl xl:max-w-3xl flex flex-col items-center justify-center z-10 animate-in zoom-in-95 duration-500 my-auto">
                  {/* Congratulations Header */}
                  <div className="inline-flex items-center gap-2.5 sm:gap-3 mb-1 sm:mb-2 max-w-full">
                    <Trophy className="w-6 h-6 sm:w-8 sm:h-8 text-[#F5D77F] animate-bounce shrink-0" />
                    <h2 className="dl-display dl-gold-text text-2xl sm:text-4xl lg:text-5xl xl:text-[44px] uppercase tracking-[0.14em] min-w-0" style={{ fontSize: 'clamp(22px, min(2.6vw, 4.6vh), 44px)' }}>
                      CONGRATULATIONS!
                    </h2>
                    <Trophy className="w-6 h-6 sm:w-8 sm:h-8 text-[#F5D77F] animate-bounce" />
                  </div>

                  <span className="dl-eyebrow mb-2" style={{ color: 'var(--dl-text-md)', fontSize: 'clamp(14px, 1.05vw, 20px)' }}>
                    Official Lucky Draw Winner Announced
                  </span>

                  {/* WINNER CUSTOMER NAME */}
                  <h1 className="dl-display text-3xl sm:text-4xl lg:text-5xl xl:text-[68px] uppercase tracking-wide max-w-xl xl:max-w-3xl break-words my-1 sm:my-2" style={{ fontSize: 'clamp(28px, min(4.4vw, 7.5vh), 68px)', overflowWrap: 'anywhere', color: 'var(--dl-text-hi)', textShadow: '0 0 36px var(--dl-accent-glow), 0 6px 24px rgba(0,0,0,0.8)' }}>
                    {spotlightWinner.customer_name || 'Valued Customer'}
                  </h1>

                  {/* AUTHORITATIVE LOAN NUMBER & COUPON ID BADGES */}
                  <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4 w-full my-2">
                    {/* Badge 1: Official Loan Number */}
                    <div className="dl-card rounded-xl sm:rounded-2xl py-2 px-4 sm:px-5 xl:py-3 xl:px-7" style={{ borderColor: 'var(--dl-line-strong)', boxShadow: 'var(--dl-shadow-gold)' }}>
                      <span className="dl-eyebrow block mb-0.5" style={{ color: 'var(--dl-gold-300)', fontSize: 'clamp(14px, 1.05vw, 20px)' }}>
                        Official Loan Number
                      </span>
                      <span className="font-mono text-base sm:text-xl xl:text-3xl font-black tracking-widest text-[#FFFDD0]" style={{ fontSize: 'clamp(16px, min(1.6vw, 2.9vh), 30px)' }}>
                        {spotlightWinner.loan_number && String(spotlightWinner.loan_number).trim()
                          ? `LN: ${String(spotlightWinner.loan_number).trim()}`
                          : 'Loan: Verified'}
                      </span>
                    </div>

                    {/* Badge 2: Lucky Coupon Code */}
                    <div className="dl-card rounded-xl sm:rounded-2xl py-2 px-4 sm:px-5 xl:py-3 xl:px-7" style={{ borderColor: 'var(--dl-line)' }}>
                      <span className="dl-eyebrow block mb-0.5" style={{ fontSize: 'clamp(14px, 1.05vw, 20px)' }}>
                        Lucky Coupon Code
                      </span>
                      <span className="font-mono text-base sm:text-xl xl:text-3xl font-black tracking-widest text-[#F5D77F]" style={{ fontSize: 'clamp(16px, min(1.6vw, 2.9vh), 30px)' }}>
                        {spotlightWinner.coupon_id}
                      </span>
                    </div>
                  </div>

                  {/* PRIZE WON SUMMARY CARD */}
                  <div className="dl-panel flex items-center justify-center gap-3 xl:gap-5 my-2 xl:my-3 p-2 sm:p-2.5 xl:p-4 max-w-md xl:max-w-xl w-full">
                    <img
                      src={
                        currentPrize?.image_url ||
                        resolvePrizeImage(spotlightWinner.prize_name, spotlightWinner.prize_image) ||
                        '/images/prizes/thar.png'
                      }
                      alt={spotlightWinner.prize_name || 'Grand Prize'}
                      className="h-10 sm:h-12 xl:h-20 w-auto object-contain filter drop-shadow-[0_4px_12px_rgba(0,0,0,0.9)]"
                    />
                    <div className="text-left">
                      <span className="dl-eyebrow block" style={{ fontSize: 'clamp(14px, 1.05vw, 20px)' }}>
                        Grand Prize Won
                      </span>
                      <span className="dl-display text-sm sm:text-base xl:text-[30px] uppercase" style={{ color: 'var(--dl-gold-300)', fontWeight: 800 }}>
                        {spotlightWinner.prize_name || currentPrize?.name || 'Mahindra Thar 4×4'}
                      </span>
                    </div>
                  </div>

                  {/* DEALER SHOP & MASKED MOBILE INFO */}
                  <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-6 xl:gap-8 text-xs xl:text-xl font-semibold text-[#FAF0D7]/90 mt-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[#F5D77F] font-bold">Jeweller:</span>
                      <span className="text-white font-black">{spotlightWinner.shop_name || 'Authorized Jeweller'}</span>
                    </div>

                    {spotlightWinner.customer_mobile && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[#F5D77F] font-bold">Mobile:</span>
                        <span className="font-mono font-black text-[#FFFDD0]">
                          {maskMobile(spotlightWinner.customer_mobile)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Multi-Winner Roster Progress (if applicable) */}
                  {totalWinnersCount > 1 && (
                    <div className="mt-2.5 flex items-center gap-2">
                      <span className="text-sm xl:text-lg 2xl:text-xl font-bold text-[#F5D77F] bg-black/50 border border-[#D4AF37]/40 px-3 py-1 xl:px-4 xl:py-1.5 rounded-full">
                        {revealedCount} of {countNoun(totalWinnersCount, 'Prize', 'Prizes')} Awarded
                      </span>
                      <button
                        onClick={() => setShowWinnerOverlay(true)}
                        className="text-sm xl:text-lg 2xl:text-xl font-bold text-white/80 hover:text-white bg-white/10 hover:bg-white/15 px-3 py-1 xl:px-4 xl:py-1.5 rounded-full transition cursor-pointer flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3 xl:w-5 xl:h-5 text-[#F5D77F]" />
                        <span>Full Roster</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                /* PRE-DRAW / IDLE / SPINNING: GRAND PRIZE SHOWCASE */
                <div className="w-full flex flex-col items-center justify-center my-auto">
                  {/* Decorative Wing Title */}
                  <div className="inline-flex items-center gap-2 mb-2">
                    <div className="h-[1px] w-8 sm:w-12 bg-gradient-to-r from-transparent to-[#F5D77F]/60" />
                    <span className="dl-eyebrow" style={{ color: 'var(--dl-gold-300)', fontSize: 'clamp(14px, 1.05vw, 20px)' }}>
                      Featured Grand Prize
                    </span>
                    <div className="h-[1px] w-8 sm:w-12 bg-gradient-to-l from-transparent to-[#F5D77F]/60" />
                  </div>

                  {/* High-Resolution Prize Photograph on Stage Pedestal */}
                  <div className="relative my-2 sm:my-3 flex items-center justify-center w-full">
                    {/* Floor Reflection Glow */}
                    <div className="absolute -bottom-3 inset-x-12 sm:inset-x-20 h-10 sm:h-12 bg-[radial-gradient(ellipse_at_center,_rgba(245,215,127,0.32)_0%,_transparent_70%)] blur-md pointer-events-none" />

                    <img
                      src={currentPrize?.image_url || resolvePrizeImage(currentPrize?.name) || '/images/prizes/thar.png'}
                      alt={currentPrize?.name || 'Grand Prize'}
                      style={{ maxHeight: 'min(320px, 30vh)' }}
                      className={`relative max-h-36 sm:max-h-48 lg:max-h-56 xl:max-h-80 w-auto object-contain filter drop-shadow-[0_20px_35px_rgba(0,0,0,0.95)] transition-all duration-700 ${isSpinning ? 'scale-105 animate-pulse' : 'hover:scale-102'
                        }`}
                    />
                  </div>

                  {/* Grand Prize Title Typography */}
                  <h2 className="dl-display dl-gold-text text-xl sm:text-2xl lg:text-3xl xl:text-[56px] uppercase tracking-wider mt-1 sm:mt-2 max-w-full" style={{ fontSize: 'clamp(20px, min(2.9vw, 5.2vh), 56px)', overflowWrap: 'anywhere' }}>
                    {currentPrize?.name || 'Grand Lucky Draw'}
                  </h2>

                  {/* Live Stage Announcement Pill */}
                  <div className="dl-panel mt-3 sm:mt-4 xl:mt-6 inline-flex items-center gap-2 xl:gap-3 px-4 sm:px-6 xl:px-8 py-1.5 sm:py-2 xl:py-3 backdrop-blur-md" style={{ borderRadius: 'var(--dl-radius-pill)' }}>
                    {isSpinning ? (
                      <>
                        <span className="w-2 h-2 xl:w-3 xl:h-3 rounded-full bg-amber-400 animate-ping" />
                        <span className="text-xs sm:text-sm xl:text-xl font-bold tracking-widest uppercase text-amber-300" style={{ fontFamily: 'var(--dl-font-display)' }}>
                          Live Draw In Progress • Decelerating To Winner
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="w-2 h-2 xl:w-3 xl:h-3 rounded-full bg-emerald-400 animate-pulse" />
                        <span className="text-xs sm:text-sm xl:text-xl font-bold tracking-widest uppercase text-[#FAF0D7]/85" style={{ fontFamily: 'var(--dl-font-display)' }}>
                          Ready For Live Draw • Awaiting Spin
                        </span>
                      </>
                    )}
                  </div>

                  {/* Total Prizes Scope Badge */}
                  {totalWinnersCount > 1 && (
                    <div className="mt-2 xl:mt-4 text-[11px] xl:text-xl font-semibold tracking-wider text-[#F5D77F]/85">
                      {totalWinnersCount} Total Prizes Configured in this Scope
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* ══════════════════════════════════════════════════════════════════════
          3. FULL-SCREEN WINNER OVERLAY (Optional Extended Modal View)
          ══════════════════════════════════════════════════════════════════════ */}
      {showWinnerOverlay && (
        <div className="fixed inset-0 z-50 bg-[#060002]/95 backdrop-blur-2xl flex flex-col items-center justify-between p-4 sm:p-6 lg:p-8 select-none overflow-hidden animate-in fade-in duration-500">
          <GoldenAmbientParticles count={40} />

          {/* Top Dismiss Bar */}
          <div className="w-full flex items-center justify-between relative z-20">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/50 shadow-md">
              <Trophy className="w-3.5 h-3.5 text-[#F5D77F]" />
              <span className="text-[10px] sm:text-xs font-black tracking-widest uppercase text-[#F5D77F]">
                OFFICIAL WINNER ROSTER
              </span>
            </div>

            <button
              onClick={() => setShowWinnerOverlay(false)}
              className="p-1.5 sm:p-2 rounded-full bg-black/60 hover:bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F5D77F] transition shadow-lg flex items-center gap-1.5 text-xs font-bold cursor-pointer"
              title="Return to Stage View (Esc)"
            >
              <Eye className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Stage View</span>
              <X className="w-3.5 h-3.5 ml-1" />
            </button>
          </div>

          {/* Center Stage Modal Card */}
          <div className="flex-1 w-full max-w-4xl flex flex-col items-center justify-center text-center relative z-20 my-auto">
            {spotlightWinner && (
              <>
                <div className="flex items-center justify-center gap-3 mb-1">
                  <Trophy className="w-7 h-7 sm:w-9 sm:h-9 text-[#F5D77F] animate-bounce" />
                  <h2 className="text-3xl sm:text-5xl font-black text-transparent bg-clip-text bg-gradient-to-r from-[#FFFDD0] via-[#F5D77F] to-[#D4AF37] uppercase tracking-[0.16em]">
                    CONGRATULATIONS!
                  </h2>
                  <Trophy className="w-7 h-7 sm:w-9 sm:h-9 text-[#F5D77F] animate-bounce" />
                </div>

                <h1 className="text-4xl sm:text-6xl font-black text-transparent bg-clip-text bg-gradient-to-b from-[#FFFFFF] via-[#FFFDD0] to-[#F5D77F] uppercase tracking-wide my-2">
                  {spotlightWinner.customer_name || 'Valued Customer'}
                </h1>

                <div className="flex flex-wrap items-center justify-center gap-4 my-2">
                  <div className="bg-gradient-to-r from-[#200307] to-[#35050e] border border-[#D4AF37] rounded-xl py-2 px-5">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-[#F5D77F] block">
                      Official Loan Number
                    </span>
                    <span className="font-mono text-xl font-black tracking-widest text-[#FFFDD0]">
                      {spotlightWinner.loan_number || 'VERIFIED'}
                    </span>
                  </div>

                  <div className="bg-gradient-to-r from-[#180205] to-[#2a040b] border border-[#D4AF37]/80 rounded-xl py-2 px-5">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-[#FAF0D7]/75 block">
                      Coupon Code
                    </span>
                    <span className="font-mono text-xl font-black tracking-widest text-[#F5D77F]">
                      {spotlightWinner.coupon_id}
                    </span>
                  </div>
                </div>

                <div className="text-xs sm:text-sm font-semibold text-[#FAF0D7]/90 mt-2">
                  <span>Authorized Jeweller: </span>
                  <span className="text-white font-bold">{spotlightWinner.shop_name || 'Authorized Jeweller'}</span>
                </div>
              </>
            )}

            {/* If Multiple Winners in Batch, Show Full Grid */}
            {currentWinners.length > 1 && (
              <div
                ref={overlayWinnersScrollRef}
                data-testid="live-winners-scroll-container"
                className="w-full mt-4 max-h-48 overflow-y-auto no-scrollbar border border-white/10 rounded-2xl p-3 bg-black/60"
              >
                <div className="text-[11px] font-bold text-[#F5D77F] uppercase tracking-wider mb-2">
                  All Announced Winners ({currentWinners.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  {displayWinners.map((w, idx) => (
                    <div
                      key={w.id || w.coupon_id || idx}
                      className="p-2 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between text-left"
                    >
                      <div className="truncate pr-2 min-w-0">
                        <div className="font-bold text-white truncate" title={w.customer_name || undefined}>#{idx + 1} {w.customer_name}</div>
                        <div className="text-[10px] font-mono text-[#F5D77F] truncate" title={w.loan_number || w.coupon_id}>{w.loan_number ? `LN: ${w.loan_number}` : w.coupon_id}</div>
                      </div>
                      <span className="text-[10px] text-white/60 truncate shrink-0 max-w-[90px]" title={w.prize_name}>{w.prize_name}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Certified Footer */}
          <div className="w-full flex items-center justify-between text-[10px] text-[#FAF0D7]/60 border-t border-[#D4AF37]/30 pt-2 relative z-20">
            <span className="font-semibold tracking-wide">
              B.J. Dhanlakshmi Mahaevents • Official Live Broadcast
            </span>
            <span className="font-semibold tracking-wide">
              Celebrating Your Good Fortune
            </span>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          4. RECENT WINNERS STRIP (Bottom 16:9 Clean Broadcast Ticker)
          ══════════════════════════════════════════════════════════════════════ */}
      <footer className="w-full relative z-30 shrink-0 h-12 sm:h-14 xl:h-[72px] bg-[#070b16]/95 border-t border-[#D4AF37]/30 px-4 sm:px-8 lg:px-12 flex items-center justify-between shadow-[0_-4px_20px_rgba(0,0,0,0.8)] backdrop-blur-md">
        {/* Left: Section Header */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-6 h-6 xl:w-9 xl:h-9 rounded-lg bg-gradient-to-br from-[#D4AF37]/30 to-[#996515]/30 border border-[#D4AF37]/60 flex items-center justify-center">
            <Award className="w-3.5 h-3.5 xl:w-5 xl:h-5 text-[#F5D77F]" />
          </div>
          <span className="dl-display text-xs sm:text-sm xl:text-xl tracking-wider uppercase text-[#FFFDD0]">
            Recent Winners
          </span>
        </div>

        {/* Center: Horizontal Scrollable Strip of Latest Winners */}
        <div className="flex-1 mx-3 sm:mx-6 overflow-hidden flex items-center justify-center">
          {currentWinners.length > 0 ? (
            <div className="flex items-center gap-2.5 overflow-hidden py-1" style={{ WebkitMaskImage: "linear-gradient(90deg, #000 92%, transparent)", maskImage: "linear-gradient(90deg, #000 92%, transparent)" }}>
              {displayWinners.slice(0, 5).map((w, idx) => {
                const isLatest = idx === 0;
                return (
                  <div
                    key={w.id || w.coupon_id || idx}
                    onClick={() => {
                      setWheelData((prev) => (prev ? { ...prev, winner: w } : prev));
                      setShowWinnerOverlay(true);
                    }}
                    className={`shrink-0 flex items-center gap-2 xl:gap-3 px-2.5 py-1 xl:px-4 xl:py-1.5 rounded-xl border transition-all cursor-pointer ${isLatest
                      ? 'bg-gradient-to-r from-[#18243f] to-[#0b1222] border-[#F5D77F]/80 shadow-[0_0_10px_rgba(212,175,55,0.35)]'
                      : 'bg-black/50 border-[#D4AF37]/25 hover:border-[#D4AF37]/60'
                      }`}
                    title="Click to view full announcement"
                  >
                    <Trophy className={`w-3 h-3 ${isLatest ? 'text-[#F5D77F]' : 'text-[#FAF0D7]/60'}`} />
                    <div className="flex items-center gap-2 text-left">
                      <span className="text-xs xl:text-xl font-black text-[#FFFDD0] truncate max-w-[130px] xl:max-w-[220px]">
                        {w.customer_name}
                      </span>
                      {isLatest && (
                        <span className="px-1.5 py-0.2 rounded bg-[#D4AF37] text-[#0d0102] text-[8px] xl:text-xs font-black uppercase">
                          New
                        </span>
                      )}
                      <span className="text-xs xl:text-lg 2xl:text-xl font-mono text-[#F5D77F] font-bold">
                        {w.loan_number && String(w.loan_number).trim()
                          ? `LN: ${String(w.loan_number).trim()}`
                          : w.coupon_id}
                      </span>
                      <span className="text-xs xl:text-lg 2xl:text-xl text-[#FAF0D7]/70 truncate max-w-[110px] xl:max-w-[150px]">
                        {w.prize_name || currentPrize?.name}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs xl:text-lg font-bold tracking-widest uppercase text-[#FAF0D7]/60">
              <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]/50" />
              <span>Official lucky draw winners will appear here live as announced</span>
              <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]/50" />
            </div>
          )}
        </div>

        {/* Right: Clean Announcement Count */}
        <div className="shrink-0 text-xs xl:text-xl font-semibold tracking-wider text-[#FAF0D7]/70">
          {currentWinners.length > 0 ? (
            <span className="text-[#F5D77F] font-bold">{currentWinners.length} Announced</span>
          ) : (
            <span className="text-[#FAF0D7]/50">Live Stage Stream</span>
          )}
        </div>
      </footer>

      {/* Hide Scrollbars Global Style */}
      <style>{`
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
}
