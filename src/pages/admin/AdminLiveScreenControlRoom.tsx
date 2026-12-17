import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import {
  Trophy,
  Award,
  Gift,
  Sparkles,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ArrowLeft,
  ExternalLink,
  Play,
  RotateCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  XCircle,
  Users,
  Ticket,
  Copy,
  Check,
  Flame,
  Layers,
  ChevronRight,
  Radio,
  Lock,
  Undo2
} from 'lucide-react';
import Confetti from '../../components/draw/Confetti';
import SpinWheel, { WheelSegment } from '../../components/draw/SpinWheel';
import { resolvePrizeImage } from '../LiveScreen';
import { levelLabel } from '../../utils/levelLabels';
import { useDrawsLocked, isDrawsLockedResponse, DRAWS_LOCKED_UI_MESSAGE } from '../../hooks/useDrawsLocked';

const getStoredAdminToken = () => {
  if (typeof window === 'undefined') return '';
  return (
    sessionStorage.getItem('admin_token') ||
    localStorage.getItem('admin_token') ||
    localStorage.getItem('token') ||
    ''
  );
};

// Authoritative Socket connection
const socket: Socket = io(window.location.origin, {
  auth: (cb) => {
    cb({ token: getStoredAdminToken() });
  },
  autoConnect: true
});

const DEFAULT_SEGMENTS: WheelSegment[] = [
  { id: '1', couponId: 'LUCKY-01', customerName: 'Dhanlakshmi', color: '#b91c1c' },
  { id: '2', couponId: 'LUCKY-02', customerName: 'Dhanlakshmi', color: '#1d4ed8' },
  { id: '3', couponId: 'LUCKY-03', customerName: 'Dhanlakshmi', color: '#b45309' },
  { id: '4', couponId: 'LUCKY-04', customerName: 'Dhanlakshmi', color: '#047857' },
  { id: '5', couponId: 'LUCKY-05', customerName: 'Dhanlakshmi', color: '#6d28d9' },
  { id: '6', couponId: 'LUCKY-06', customerName: 'Dhanlakshmi', color: '#c2410c' },
  { id: '7', couponId: 'LUCKY-07', customerName: 'Dhanlakshmi', color: '#0f766e' },
  { id: '8', couponId: 'LUCKY-08', customerName: 'Dhanlakshmi', color: '#be185d' },
];

export default function AdminLiveScreenControlRoom() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  // URL Parameters
  const paramDrawLevel = searchParams.get('drawLevel') || 'BSM';
  const paramZsmId = searchParams.get('zsmId') ? Number(searchParams.get('zsmId')) : null;
  const paramScopeId = searchParams.get('scopeId') ? Number(searchParams.get('scopeId')) : null;
  const paramBatchId = searchParams.get('batchId') || null;

  // Authentication Token Helper with multi-tab storage sync
  const getAuthToken = useCallback(() => {
    let token = sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || localStorage.getItem('token') || '';
    if (token && !sessionStorage.getItem('admin_token')) {
      sessionStorage.setItem('admin_token', token);
    }
    return token;
  }, []);

  // Control Room Data State
  const [scopePreview, setScopePreview] = useState<any | null>(null);
  const [participants, setParticipants] = useState<any[]>([]);
  const [prizesList, setPrizesList] = useState<any[]>([]);
  const [loadingScope, setLoadingScope] = useState<boolean>(true);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [copiedWinners, setCopiedWinners] = useState<boolean>(false);

  // Active Batch & Draw Execution State
  const [activeBatch, setActiveBatch] = useState<any | null>(null);
  const [revealedWinners, setRevealedWinners] = useState<any[]>([]);
  const [wheelSegments, setWheelSegments] = useState<WheelSegment[]>(DEFAULT_SEGMENTS);
  const [winningIndex, setWinningIndex] = useState<number>(0);
  const [isSpinning, setIsSpinning] = useState<boolean>(false);
  const [hasLanded, setHasLanded] = useState<boolean>(false);
  const [showConfetti, setShowConfetti] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [isReverting, setIsReverting] = useState<boolean>(false);
  // DRAW LOCK (DB-only, server answers 423): Revert is disabled while locked
  const { drawsLocked, refreshDrawsLocked } = useDrawsLocked();

  // Audio & Fullscreen
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const tickAudioRef = useRef<HTMLAudioElement | null>(null);
  const winAudioRef = useRef<HTMLAudioElement | null>(null);

  // Dynamic Wheel Sizing
  const [wheelSize, setWheelSize] = useState<number>(440);

  // Responsive Wheel Sizing
  useEffect(() => {
    const updateSize = () => {
      if (typeof window === 'undefined') return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      
      // Calculate max available height for the wheel inside Column 2
      // Top header: 64px, container padding: ~24px, col padding: ~32px, subhead: ~30px, slot machine: ~120px, controls: ~80px
      // Available height for wheel = h - 330px.
      const availableHeightForWheel = Math.max(220, h - 330);

      if (w < 640) {
        setWheelSize(Math.min(w - 32, 280, availableHeightForWheel));
      } else if (w < 1024) {
        setWheelSize(Math.min(w * 0.45, 320, availableHeightForWheel));
      } else {
        const maxFromWidth = Math.min(w * 0.32, 440);
        // Height ceilings by standard screen height tiers:
        let maxFromHeight = 440;
        if (h <= 720) {
          maxFromHeight = 290;
        } else if (h <= 768) {
          maxFromHeight = 320;
        } else if (h <= 900) {
          maxFromHeight = 380;
        }
        setWheelSize(Math.max(240, Math.min(maxFromWidth, maxFromHeight, availableHeightForWheel)));
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // Track Fullscreen
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  };

  // Sound effects helper
  const playSound = useCallback((type: 'tick' | 'win') => {
    if (isMuted) return;
    try {
      if (type === 'win') {
        if (!winAudioRef.current) {
          winAudioRef.current = new Audio('/sounds/win.mp3');
        }
        winAudioRef.current.currentTime = 0;
        winAudioRef.current.play().catch(() => {});
      } else if (type === 'tick') {
        if (!tickAudioRef.current) {
          tickAudioRef.current = new Audio('/sounds/tick.mp3');
        }
        tickAudioRef.current.currentTime = 0;
        tickAudioRef.current.play().catch(() => {});
      }
    } catch {
      // Audio autoplay policy fallback
    }
  }, [isMuted]);

  // Load Scope Intel & Eligible Participants
  const loadScopeIntel = useCallback(async () => {
    if (!paramScopeId) {
      setLoadingScope(false);
      return;
    }
    setLoadingScope(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const headers = { Authorization: `Bearer ${token}` };

      // 1. Fetch preview-scope immediately (renders scope name, eligibility, condition in ~20ms)
      const zsmQuery = paramZsmId ? `&zsmId=${paramZsmId}` : '';
      fetch(`/api/draw/preview-scope?drawLevel=${paramDrawLevel}${zsmQuery}&scopeId=${paramScopeId}`, { headers })
        .then(r => r.json())
        .then(data => {
          if (data?.success && data.preview) {
            setScopePreview(data.preview);
            setLoadingScope(false);
          }
        })
        .catch(console.error);

      // 2. Fetch prizes in parallel (renders gift breakdown & prize showcase in ~20ms)
      fetch(`/api/draw/prizes?drawLevel=${paramDrawLevel}${zsmQuery}&scopeId=${paramScopeId}`, { headers })
        .then(r => r.json())
        .then(data => {
          if (data?.success && Array.isArray(data.prizes)) {
            setPrizesList(data.prizes);
          }
        })
        .catch(console.error);

      // 3. Fetch participants for wheel segments (~3.5s for 1000 participants)
      fetch(`/api/draw/scope/participants?drawLevel=${paramDrawLevel}${zsmQuery}&scopeId=${paramScopeId}`, { headers })
        .then(r => r.json())
        .then(data => {
          if (data?.success && Array.isArray(data.participants)) {
            setParticipants(data.participants);
            // Build stationary wheel preview segments if no active batch yet
            if (!activeBatch && data.participants.length > 0) {
              const sample = data.participants.slice(0, 32);
              const colors = ['#b91c1c', '#1d4ed8', '#b45309', '#047857', '#6d28d9', '#c2410c', '#0f766e', '#be185d'];
              const segments: WheelSegment[] = sample.map((p: any, idx: number) => ({
                id: String(p.coupon_id || idx),
                couponId: p.coupon_id || `CPN-${idx + 1}`,
                customerName: p.customer_name || 'Customer',
                shopName: p.shop_name,
                loanNumber: p.loan_number || null,
                color: colors[idx % colors.length],
                label: p.customer_name || p.coupon_id
              }));
              setWheelSegments(segments);
            }
          }
        })
        .catch(console.error);
    } catch (err: any) {
      console.error('Error loading scope intel:', err);
      setErrorMessage('Failed to load scope details from server.');
    } finally {
      setLoadingScope(false);
    }
  }, [paramScopeId, paramDrawLevel, paramZsmId, getAuthToken, activeBatch]);

  // Load Active Batch if one exists
  const loadBatchWinners = useCallback(async (bId: string) => {
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/draw/batch/winners?batchId=${encodeURIComponent(bId)}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.success) {
        const batchInfo = {
          batch_id: bId,
          scope_name: data.batch?.scope_name || data.scope_name,
          draw_level: data.batch?.draw_level || data.draw_level,
          total_winners_count: data.batch?.total_winners_count || (data.winners?.length || 0),
          revealed_winners_count: data.batch?.revealed_winners_count || (data.winners?.length || 0),
          winners: data.winners || []
        };
        setActiveBatch(batchInfo);
        setRevealedWinners(data.winners || []);
        if (data.batch?.revealed_winners_count >= data.batch?.total_winners_count) {
          setHasLanded(true);
        }
      }
    } catch (err) {
      console.error('Error loading batch winners:', err);
    }
  }, [getAuthToken]);

  // Check server broadcast live state on mount
  useEffect(() => {
    loadScopeIntel();

    if (paramBatchId) {
      loadBatchWinners(paramBatchId);
    } else {
      // Check if there is an active broadcast batch
      const token = getAuthToken();
      fetch('/api/draw/live-state', {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      })
        .then(res => res.json())
        .then(data => {
          if (data.success && data.liveState?.batchId) {
            loadBatchWinners(data.liveState.batchId);
            if (data.liveState.wheelSegments?.length > 0) {
              setWheelSegments(data.liveState.wheelSegments);
              setWinningIndex(data.liveState.winningIndex || 0);
            }
          }
        })
        .catch(() => {});
    }
  }, [loadScopeIntel, paramBatchId, loadBatchWinners]);

  // Socket.IO synchronization with live audience screen
  useEffect(() => {
    socket.on('BATCH_SPIN_TRIGGERED', (data) => {
      if (data) {
        if (data.wheelSegments?.length > 0) {
          setWheelSegments(data.wheelSegments);
          setWinningIndex(data.winningIndex ?? 0);
        }
        setIsSpinning(true);
        setHasLanded(false);
        setShowConfetti(false);
        playSound('tick');
      }
    });

    socket.on('BATCH_DRAW_COMPLETED', (data) => {
      if (data) {
        if (data.batchId) {
          setActiveBatch((prev: any) => ({
            ...prev,
            batch_id: data.batchId,
            scope_name: data.scopeName,
            total_winners_count: data.totalWinnersCount || (data.winners?.length || 0),
            winners: data.winners || []
          }));
        }
        if (Array.isArray(data.winners)) {
          setRevealedWinners(data.winners);
        }
        if (data.wheelSegments?.length > 0) {
          setWheelSegments(data.wheelSegments);
          setWinningIndex(data.winningIndex ?? 0);
        }
      }
    });

    socket.on('BATCH_WINNER_REVEALED', (data) => {
      if (data && Array.isArray(data.revealedWinners)) {
        setRevealedWinners(data.revealedWinners);
      }
    });

    socket.on('CLEAR_LIVE_SCREEN', () => {
      setActiveBatch(null);
      setRevealedWinners([]);
      setIsSpinning(false);
      setHasLanded(false);
      setShowConfetti(false);
      setStatusMessage('Live stage cleared.');
    });

    socket.on('BATCH_DRAW_REVERTED', (data) => {
      setActiveBatch(null);
      setRevealedWinners([]);
      setIsSpinning(false);
      setHasLanded(false);
      setShowConfetti(false);
      setStatusMessage(`Batch #${data.batchId} successfully reverted.`);
      loadScopeIntel();
    });

    return () => {
      socket.off('BATCH_SPIN_TRIGGERED');
      socket.off('BATCH_DRAW_COMPLETED');
      socket.off('BATCH_WINNER_REVEALED');
      socket.off('CLEAR_LIVE_SCREEN');
      socket.off('BATCH_DRAW_REVERTED');
    };
  }, [playSound, loadScopeIntel]);

  // Current Featured Prize (from active batch, gift breakdown, or preview)
  const currentPrize = useMemo(() => {
    // If active batch has winners, use current winner's prize
    if (revealedWinners.length > 0 && revealedWinners[0]?.prize_name) {
      const pName = revealedWinners[0].prize_name;
      return {
        name: pName,
        image_url: resolvePrizeImage(pName, revealedWinners[0].prize_image),
        quantity: activeBatch?.total_winners_count || 1,
        tier: revealedWinners[0].tier || 'Grand Prize'
      };
    }
    // If scopePreview has gift breakdown, use first item
    if (scopePreview?.gift_breakdown?.length > 0) {
      const first = scopePreview.gift_breakdown[0];
      return {
        name: first.prize_name || first.name,
        image_url: resolvePrizeImage(first.prize_name || first.name, first.image_url),
        quantity: first.quantity || 1,
        tier: first.tier || 'Prize'
      };
    }
    // If prizesList has items
    if (prizesList.length > 0) {
      const first = prizesList[0];
      return {
        name: first.name,
        image_url: resolvePrizeImage(first.name, first.image_url),
        quantity: first.total_quantity || 1,
        tier: first.tier || 'Prize'
      };
    }
    return {
      name: `${scopePreview?.scope_name || 'Grand'} Lucky Draw`,
      image_url: '/dhanlakshmiLogo.png',
      quantity: 1,
      tier: 'Lucky Draw'
    };
  }, [revealedWinners, activeBatch, scopePreview, prizesList]);

  // Current Authoritative Winner for Spotlight Card
  const spotlightWinner = useMemo(() => {
    if (revealedWinners.length > 0) return revealedWinners[0];
    if (activeBatch?.winners?.length > 0) return activeBatch.winners[0];
    if (hasLanded && wheelSegments[winningIndex]) {
      const seg = wheelSegments[winningIndex];
      return {
        customer_name: seg.customerName,
        loan_number: seg.loanNumber,
        coupon_id: seg.couponId,
        shop_name: seg.shopName,
        prize_name: currentPrize.name
      };
    }
    return null;
  }, [revealedWinners, activeBatch, hasLanded, wheelSegments, winningIndex, currentPrize]);

  // Candidate loan numbers for slot machine
  const candidateLoanNumbers = useMemo(() => {
    if (wheelSegments.length > 0) {
      return wheelSegments.map(s => s.loanNumber).filter((num): num is string => Boolean(num));
    }
    return [];
  }, [wheelSegments]);

  // Derived Metrics
  const totalWinnersCount = activeBatch?.total_winners_count || (scopePreview?.total_gifts || 0);
  const announcedCount = revealedWinners.length;
  const remainingCount = Math.max(0, totalWinnersCount - announcedCount);
  const isAllRevealed = totalWinnersCount > 0 && announcedCount >= totalWinnersCount;

  // Wheel Spin Completed Callback
  const handleWheelSpinEnd = useCallback((winnerSegment: WheelSegment) => {
    setIsSpinning(false);
    setHasLanded(true);
    setShowConfetti(true);
    playSound('win');

    // Notify backend reveal is done
    fetch('/api/draw/reveal-done', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-broadcast-passcode': 'START123' }
    }).catch(console.error);
  }, [playSound]);

  // OPERATOR ACTIONS:

  // 1. Execute Draw & Trigger 25s Spin
  const handleStartDrawAndSpin = async () => {
    if (isSpinning || actionLoading) return;
    setActionLoading(true);
    setErrorMessage('');
    setStatusMessage('Executing backend draw transaction & committing winners...');

    try {
      const token = getAuthToken();

      // If batch doesn't exist yet, execute draw batch transaction
      let currentBatchId = activeBatch?.batch_id;
      let batchData = activeBatch;

      if (!currentBatchId) {
        const execRes = await fetch('/api/draw/batch/execute-complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            drawLevel: paramDrawLevel,
            zsmId: paramZsmId,
            scopeId: paramScopeId
          })
        });
        const data = await execRes.json();
        if (!execRes.ok || !data.success) {
          throw new Error(data.message || 'Failed to execute draw on server.');
        }

        currentBatchId = data.batch_id;
        batchData = {
          batch_id: data.batch_id,
          draw_level: data.draw_level,
          scope_name: data.scope_name,
          scope_id: data.scope_id,
          total_winners_count: data.total_winners_count,
          winners: data.winners,
          winning_index: data.winning_index ?? 0,
          wheel_segments: data.wheel_segments || []
        };
        setActiveBatch(batchData);
        setRevealedWinners(data.winners || []);
        if (data.wheel_segments?.length > 0) {
          setWheelSegments(data.wheel_segments);
          setWinningIndex(data.winning_index ?? 0);
        }
      }

      // Now trigger the authoritative 25s synchronized spin
      setStatusMessage('Broadcasting 25s synchronized spin to all audience screens...');
      const spinRes = await fetch('/api/draw/batch/spin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          batchId: currentBatchId,
          scopeName: batchData?.scope_name || scopePreview?.scope_name,
          scopeId: paramScopeId,
          totalWinnersCount: batchData?.total_winners_count,
          wheelSegments: batchData?.wheel_segments || wheelSegments,
          winningIndex: batchData?.winning_index ?? winningIndex,
          currentWinner: batchData?.winners?.[0]
        })
      });
      const spinData = await spinRes.json();
      if (!spinRes.ok || !spinData.success) {
        throw new Error(spinData.message || 'Failed to trigger spin broadcast.');
      }

      setIsSpinning(true);
      setHasLanded(false);
      setShowConfetti(false);
      setStatusMessage('Spinning active — decelerating smoothly to winning slice (25s)...');
    } catch (err: any) {
      console.error('Draw execution error:', err);
      setErrorMessage(err.message || 'An error occurred while executing the draw.');
    } finally {
      setActionLoading(false);
    }
  };

  // 2. Reveal Next Winner (Multi-winner scopes)
  const handleRevealNextWinner = async () => {
    if (!activeBatch?.batch_id || actionLoading) return;
    setActionLoading(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/batch/reveal-next', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ batchId: activeBatch.batch_id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to reveal next winner.');
      }
      setStatusMessage(`Next winner revealed! Total revealed: ${data.revealedCount}/${data.totalWinnersCount}`);
      loadBatchWinners(activeBatch.batch_id);
      playSound('win');
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to reveal next winner.');
    } finally {
      setActionLoading(false);
    }
  };

  // 3. Complete All Remaining Winners
  const handleCompleteAll = async () => {
    if (!activeBatch?.batch_id || actionLoading) return;
    if (!window.confirm('Commit and reveal all remaining winners for this scope?')) return;
    setActionLoading(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/batch/complete-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ batchId: activeBatch.batch_id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to complete all winners.');
      }
      setStatusMessage('All winners successfully completed and announced.');
      loadBatchWinners(activeBatch.batch_id);
      playSound('win');
      setShowConfetti(true);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to complete all winners.');
    } finally {
      setActionLoading(false);
    }
  };

  // 4. Prepare Next Prize / Clear Stage
  const handleClearStage = async () => {
    if (actionLoading) return;
    if (!window.confirm('Reset live screen and prepare stage for the next prize?')) return;
    setActionLoading(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'x-broadcast-passcode': 'START123'
        }
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to clear live stage.');
      }
      setActiveBatch(null);
      setRevealedWinners([]);
      setIsSpinning(false);
      setHasLanded(false);
      setShowConfetti(false);
      setStatusMessage('Stage prepared and cleared for next prize.');
      loadScopeIntel();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to clear live screen.');
    } finally {
      setActionLoading(false);
    }
  };

  // 5. Revert Batch
  const handleRevertBatch = async () => {
    const bId = activeBatch?.batch_id || scopePreview?.completed_batch?.batch_id;
    if (!bId || isReverting) return;
    const confirmReason = window.prompt(
      `CAUTION: Reverting Batch #${bId} will restore coupons and return all prizes to inventory. Please enter the reason for revert:`,
      'Operator manual revert from Draw Control Room'
    );
    if (!confirmReason) return;

    setIsReverting(true);
    setErrorMessage('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/draw/batch/revert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ batchId: bId, reason: confirmReason })
      });
      const data = await res.json();
      if (isDrawsLockedResponse(res.status, data)) refreshDrawsLocked();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to revert batch.');
      }
      setActiveBatch(null);
      setRevealedWinners([]);
      setIsSpinning(false);
      setHasLanded(false);
      setShowConfetti(false);
      setStatusMessage(`Batch #${bId} reverted successfully. Coupons and prize inventory restored.`);
      loadScopeIntel();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to revert batch.');
    } finally {
      setIsReverting(false);
    }
  };

  // Copy winners to clipboard
  const handleCopyWinners = () => {
    if (revealedWinners.length === 0) return;
    const text = revealedWinners.map((w, i) =>
      `#${i + 1} | ${w.customer_name} | Loan: ${w.loan_number || 'N/A'} | Coupon: ${w.coupon_id} | Prize: ${w.prize_name} | Shop: ${w.shop_name || 'N/A'}`
    ).join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopiedWinners(true);
      setTimeout(() => setCopiedWinners(false), 2500);
    });
  };

  // Open Audience Display in targeted new tab
  const handleOpenAudienceDisplay = () => {
    window.open('/live-screen', 'dhanlakshmi_audience_display');
  };

  // Return to Dashboard
  const handleReturnToDashboard = () => {
    if (window.opener) {
      try {
        window.opener.focus();
      } catch {}
      window.close();
    } else {
      navigate('/admin/draws');
    }
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#070001] text-white flex flex-col select-none font-sans">
      {/* Background Ambience & Lighting */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[900px] h-[500px] bg-gradient-to-b from-[#b91c1c]/20 via-[#d4af37]/10 to-transparent blur-3xl rounded-full" />
        <div className="absolute -bottom-32 left-10 w-96 h-96 bg-[#d4af37]/10 blur-3xl rounded-full" />
        <div className="absolute top-1/3 right-10 w-96 h-96 bg-[#b91c1c]/15 blur-3xl rounded-full" />
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage:
              'radial-gradient(#f5d77f 1px, transparent 1px), radial-gradient(#d4af37 1px, transparent 1px)',
            backgroundSize: '36px 36px',
            backgroundPosition: '0 0, 18px 18px'
          }}
        />
      </div>

      {/* Confetti Animation */}
      {showConfetti && <Confetti />}

      {/* TOP MASTER OPERATOR COMMAND BAR */}
      <header className="relative z-20 h-16 border-b border-[#d4af37]/25 bg-black/60 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between gap-3">
        {/* Left: Branding & Status */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5">
            <img src="/dhanlakshmiLogo.png" alt="Dhanlakshmi" className="h-9 w-auto object-contain drop-shadow" />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-black tracking-widest text-[#f5d77f] uppercase">Dhanlakshmi</span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-[#d4af37]/20 text-[#f5d77f] border border-[#d4af37]/40">
                  MAHAEVENTS
                </span>
              </div>
              <h1 className="text-sm font-bold text-white tracking-tight flex items-center gap-1.5 leading-none mt-0.5">
                <span>Draw Control Room</span>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  LIVE
                </span>
              </h1>
            </div>
          </div>

          {/* Scope Hierarchy Badge */}
          <div className="hidden md:flex items-center gap-2 ml-4 pl-4 border-l border-white/10 text-xs">
            <span className="px-2 py-0.5 rounded-md font-bold bg-[#1a5fb4]/30 text-blue-300 border border-[#1a5fb4]/50">
              {levelLabel(paramDrawLevel)} Level
            </span>
            <span className="font-semibold text-white truncate max-w-[200px]" title={scopePreview?.scope_name}>
              {scopePreview?.scope_name || `Scope #${paramScopeId || 'All'}`}
            </span>
            {scopePreview?.zsm_id && paramDrawLevel !== 'ZSM' && (
              <span className="text-white/60 text-[11px]">
                <span title={`ID ${scopePreview.zsm_id}`}>{scopePreview.zsm_name || levelLabel('ZSM')}</span>
              </span>
            )}
          </div>
        </div>

        {/* Center: Live Execution State Pill */}
        <div className="hidden lg:flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs">
          <Radio className={`w-3.5 h-3.5 ${isSpinning ? 'text-amber-400 animate-spin' : hasLanded ? 'text-emerald-400' : 'text-blue-400'}`} />
          <span className="text-white/70 font-medium">Status:</span>
          <span className={`font-bold ${isSpinning ? 'text-amber-300' : hasLanded ? 'text-emerald-300' : 'text-blue-300'}`}>
            {isSpinning
              ? 'Spinning (25s Synchronization)'
              : isAllRevealed
              ? 'Draw Completed'
              : hasLanded
              ? 'Winner Committed'
              : scopePreview?.is_locked
              ? 'Scope Locked'
              : 'Ready to Draw'}
          </span>
          {activeBatch?.batch_id && (
            <span className="text-white/40 text-[11px] font-mono">
              (Batch #{activeBatch.batch_id})
            </span>
          )}
        </div>

        {/* Right: Operator Utility Controls */}
        <div className="flex items-center gap-2">
          {/* Audience Display Shortcut Link */}
          <button
            onClick={handleOpenAudienceDisplay}
            title="Open Live Audience Display (/live-screen) in new tab"
            className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#d4af37]/20 to-[#f5d77f]/10 hover:from-[#d4af37]/30 hover:to-[#f5d77f]/20 border border-[#d4af37]/40 text-[#f5d77f] font-bold text-xs flex items-center gap-1.5 transition shadow-sm"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Audience Display</span>
          </button>

          {/* Audio Mute / Unmute */}
          <button
            onClick={() => setIsMuted(prev => !prev)}
            title={isMuted ? 'Unmute Sound' : 'Mute Sound'}
            className={`p-2 rounded-lg border transition ${
              isMuted
                ? 'bg-rose-950/40 text-rose-300 border-rose-800/50 hover:bg-rose-900/40'
                : 'bg-white/5 text-white/80 border-white/10 hover:bg-white/10'
            }`}
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          {/* Fullscreen Toggle */}
          <button
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
            className="p-2 rounded-lg bg-white/5 text-white/80 border border-white/10 hover:bg-white/10 transition"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {/* Return to Dashboard */}
          <button
            onClick={handleReturnToDashboard}
            title="Return to Admin Draws Dashboard"
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white/90 border border-white/15 text-xs font-semibold flex items-center gap-1 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Dashboard</span>
          </button>
        </div>
      </header>

      {/* ALERT & STATUS NOTIFICATION BARS */}
      {statusMessage && (
        <div className="relative z-20 px-4 py-2 bg-gradient-to-r from-amber-950/80 via-black/80 to-amber-950/80 border-b border-amber-500/30 text-amber-200 text-xs font-medium flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[#f5d77f] animate-pulse" />
            <span>{statusMessage}</span>
          </div>
          <button onClick={() => setStatusMessage('')} className="text-amber-400 hover:text-amber-200 text-xs">
            ✕
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="relative z-20 px-4 py-2 bg-gradient-to-r from-red-950/90 via-black/80 to-red-950/90 border-b border-red-500/40 text-red-200 text-xs font-medium flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
            <span>{errorMessage}</span>
          </div>
          <button onClick={() => setErrorMessage('')} className="text-red-300 hover:text-white text-xs">
            ✕
          </button>
        </div>
      )}

      {/* MAIN 3-COLUMN VIEWPORT CONTENT */}
      <main className="relative z-10 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden">
        
        {/* COLUMN 1 (3 Cols): SCOPE & PRIZE INTEL */}
        <section className="lg:col-span-3 flex flex-col gap-3 overflow-y-auto pr-1">
          {/* Scope Intel Card */}
          <div className="bg-black/40 border border-[#d4af37]/25 rounded-2xl p-4 backdrop-blur-md shadow-lg flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#f5d77f] uppercase tracking-wider">
                <ShieldCheck className="w-4 h-4 text-[#d4af37]" />
                <span>Scope Intel</span>
              </div>
              <span className={`px-2 py-0.5 text-[10px] font-extrabold rounded-full uppercase border ${
                scopePreview?.is_locked
                  ? 'bg-rose-950/50 text-rose-300 border-rose-700/40'
                  : 'bg-emerald-950/50 text-emerald-300 border-emerald-700/40'
              }`}>
                {scopePreview?.is_locked ? 'Locked' : 'Eligible'}
              </span>
            </div>

            <div>
              <h2 className="text-base font-bold text-white leading-tight">
                {scopePreview?.scope_name || 'Loading Scope...'}
              </h2>
              <p className="text-xs text-white/50 mt-0.5">
                {paramDrawLevel} Draw Scope • ID #{paramScopeId || 'N/A'}
              </p>
            </div>

            {/* Scope Counters Grid */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="bg-white/5 border border-white/10 rounded-xl p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-white/60">
                  <Ticket className="w-3 h-3 text-[#f5d77f]" />
                  <span>Issued Coupons</span>
                </div>
                <div className="text-lg font-black text-[#f5d77f] mt-1">
                  {scopePreview?.issued_coupons ?? (scopePreview?.customer_assigned_coupons ?? 0)}
                </div>
              </div>

              <div className="bg-white/5 border border-white/10 rounded-xl p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-white/60">
                  <Users className="w-3 h-3 text-blue-400" />
                  <span>Participants</span>
                </div>
                <div className="text-lg font-black text-white mt-1">
                  {scopePreview?.eligible_unique_customers ?? participants.length}
                </div>
              </div>
            </div>

            {/* Applicable Rule & Condition */}
            <div className="bg-gradient-to-br from-white/[0.04] to-transparent border border-white/10 rounded-xl p-2.5 text-xs">
              <div className="text-white/50 text-[10px] uppercase font-semibold">Applicable Rule</div>
              <div className="font-bold text-amber-300 mt-0.5">
                {scopePreview?.applicable_condition?.rule_name || (scopePreview?.is_locked ? 'Below Minimum Threshold' : 'Standard Diamond Rule')}
              </div>
              {scopePreview?.applicable_condition?.min_coupons && (
                <div className="text-[11px] text-white/70 mt-1 flex items-center gap-1">
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span>Threshold met: {scopePreview.applicable_condition.min_coupons}+ coupons required</span>
                </div>
              )}
              {scopePreview?.lock_reason && scopePreview.is_locked && (
                <div className="text-[11px] text-rose-300 mt-1 flex items-start gap-1">
                  <Lock className="w-3 h-3 mt-0.5 text-rose-400 shrink-0" />
                  <span>{scopePreview.lock_reason}</span>
                </div>
              )}
              {Number(scopePreview?.excluded_no_loan_number_count || 0) > 0 && (
                <div className="text-[11px] text-amber-300 mt-1.5 flex items-start gap-1">
                  <AlertTriangle className="w-3 h-3 mt-0.5 text-amber-400 shrink-0" />
                  <span>{scopePreview.excluded_no_loan_number_count} customer(s) excluded (no loan number)</span>
                </div>
              )}
            </div>
          </div>

          {/* Current Prize Showcase Card */}
          <div className="bg-gradient-to-b from-[#1b0306]/80 via-black/60 to-[#120002]/80 border border-[#d4af37]/30 rounded-2xl p-4 backdrop-blur-md shadow-xl flex flex-col items-center text-center relative overflow-hidden">
            <div className="absolute top-2 right-2">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-[#d4af37]/20 text-[#f5d77f] border border-[#d4af37]/40 uppercase tracking-wider">
                {currentPrize.tier}
              </span>
            </div>

            <div className="w-full flex items-center gap-1.5 text-xs font-bold text-[#f5d77f] uppercase tracking-wider mb-2">
              <Gift className="w-4 h-4 text-[#d4af37]" />
              <span>Current Prize Showcase</span>
            </div>

            {/* High-Resolution Transparent Prize Image */}
            <div className="relative w-36 h-36 my-1 flex items-center justify-center">
              <div className="absolute inset-0 bg-[#d4af37]/15 rounded-full blur-xl scale-95 animate-pulse" />
              <img
                src={currentPrize.image_url}
                alt={currentPrize.name}
                className="relative max-h-32 max-w-32 object-contain drop-shadow-[0_10px_20px_rgba(212,175,55,0.35)] transition-transform duration-500 hover:scale-105"
                onError={(e: any) => {
                  e.target.src = '/dhanlakshmiLogo.png';
                }}
              />
            </div>

            <h3 className="text-base font-black text-transparent bg-clip-text bg-gradient-to-r from-amber-100 via-[#f5d77f] to-amber-200 mt-1">
              {currentPrize.name}
            </h3>

            <div className="mt-2 flex items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-lg bg-black/60 border border-white/10 text-white/80 font-semibold">
                Allocation: <span className="text-[#f5d77f] font-bold">{currentPrize.quantity} Units</span>
              </span>
            </div>
          </div>

          {/* Scope Gift Breakdown List */}
          <div className="flex-1 bg-black/40 border border-white/10 rounded-2xl p-3.5 backdrop-blur-md flex flex-col gap-2 min-h-[140px] overflow-hidden">
            <div className="flex items-center justify-between text-xs font-bold text-white/80">
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#d4af37]" />
                <span>Prize Allocation ({scopePreview?.total_gifts || prizesList.length})</span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {(scopePreview?.gift_breakdown || prizesList).map((g: any, idx: number) => {
                const pName = g.prize_name || g.name;
                const isCurrent = pName === currentPrize.name;
                return (
                  <div
                    key={idx}
                    className={`flex items-center justify-between p-2 rounded-xl text-xs transition border ${
                      isCurrent
                        ? 'bg-[#d4af37]/15 border-[#d4af37]/50 text-white font-bold'
                        : 'bg-white/[0.02] border-white/5 text-white/70'
                    }`}
                  >
                    <div className="flex items-center gap-2 truncate">
                      <span className="text-[10px] font-mono text-white/40">#{idx + 1}</span>
                      <span className="truncate">{pName}</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-black/50 text-[#f5d77f] font-mono font-bold text-[11px] shrink-0">
                      ×{g.quantity || g.total_quantity || 1}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* COLUMN 2 (6 Cols): CENTER MASTER STAGE (LARGE SPIN WHEEL & COMMAND CONSOLE) */}
        <section className="lg:col-span-6 flex flex-col items-center justify-between bg-black/30 border border-[#d4af37]/20 rounded-3xl p-3 sm:p-4 backdrop-blur-md relative overflow-hidden shadow-2xl min-h-0">
          {/* Wheel Stage Ambient Halo */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] bg-gradient-to-b from-[#d4af37]/10 via-[#b91c1c]/10 to-transparent rounded-full blur-3xl pointer-events-none" />

          {/* Master Stage Top Subhead */}
          <div className="w-full flex items-center justify-between z-10 px-2 mb-1 shrink-0">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#d4af37] animate-ping" />
              <span className="text-xs font-black tracking-widest text-[#f5d77f] uppercase">
                25-Second Synchronized Wheel
              </span>
            </div>
            {scopePreview?.completed_batch && !activeBatch && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Completed Batch #{scopePreview.completed_batch.batch_id}
              </span>
            )}
          </div>

          {/* LARGE INTERACTIVE SPIN WHEEL WITH AUTHORITATIVE SLOT MACHINE */}
          <div className="relative z-10 my-auto flex-1 flex items-center justify-center min-h-0">
            <SpinWheel
              size={wheelSize}
              segments={wheelSegments}
              winningIndex={winningIndex}
              isSpinning={isSpinning}
              spinDurationMs={25000}
              showSlotMachine={true}
              winningLoanNumber={spotlightWinner?.loan_number}
              candidateLoanNumbers={candidateLoanNumbers}
              winnerCustomerName={spotlightWinner?.customer_name}
              prizeName={currentPrize.name}
              onSpinEnd={handleWheelSpinEnd}
            />
          </div>

          {/* OPERATOR COMMAND CONSOLE */}
          <div className="relative z-10 w-full mt-2 pt-2.5 border-t border-white/10 flex flex-col gap-2 shrink-0">
            {/* Primary Action Button Bar */}
            <div className="flex flex-col sm:flex-row items-center gap-2 w-full">
              {!isSpinning && (!activeBatch || hasLanded) ? (
                <button
                  onClick={handleStartDrawAndSpin}
                  disabled={actionLoading || scopePreview?.is_locked}
                  className={`flex-1 w-full py-3.5 px-6 rounded-2xl font-black text-sm tracking-wide uppercase flex items-center justify-center gap-2.5 shadow-xl transition-all transform duration-200 ${
                    scopePreview?.is_locked
                      ? 'bg-gray-800 text-gray-500 cursor-not-allowed border border-gray-700'
                      : 'bg-gradient-to-r from-[#d4af37] via-[#f5d77f] to-[#d4af37] text-black hover:scale-[1.02] active:scale-[0.99] hover:shadow-[0_0_30px_rgba(212,175,55,0.6)] cursor-pointer'
                  }`}
                >
                  {actionLoading ? (
                    <>
                      <RotateCw className="w-5 h-5 animate-spin text-black" />
                      <span>Executing Batch Draw...</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-5 h-5 fill-black" />
                      <span>Start Draw & Spin Wheel (25s)</span>
                    </>
                  )}
                </button>
              ) : isSpinning ? (
                <div className="flex-1 w-full py-3.5 px-6 rounded-2xl bg-amber-500/20 border-2 border-amber-400 text-amber-300 font-black text-sm flex items-center justify-center gap-3 animate-pulse">
                  <RotateCw className="w-5 h-5 animate-spin text-amber-300" />
                  <span>SPINNING ACTIVE • DECELERATING TO WINNER (25s)</span>
                </div>
              ) : null}

              {/* Multi-Winner Secondary Actions (Reveal Next / Complete All) */}
              {activeBatch && hasLanded && remainingCount > 0 && (
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    onClick={handleRevealNextWinner}
                    disabled={actionLoading}
                    className="flex-1 sm:flex-none px-4 py-3.5 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition"
                  >
                    <span>Reveal Next Winner ({remainingCount})</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    onClick={handleCompleteAll}
                    disabled={actionLoading}
                    className="px-4 py-3.5 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition"
                  >
                    <span>Complete All</span>
                  </button>
                </div>
              )}
            </div>

            {/* Operator Utility Strip: Prepare Next / Clear Stage & Revert Batch */}
            <div className="flex items-center justify-between text-xs text-white/60 px-1">
              <div className="flex items-center gap-2">
                <button
                  onClick={handleClearStage}
                  disabled={actionLoading || isSpinning}
                  className="hover:text-white flex items-center gap-1 transition px-2 py-1 rounded bg-white/5 border border-white/10"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Prepare Next Prize / Clear</span>
                </button>
              </div>

              {(activeBatch?.batch_id || scopePreview?.completed_batch?.batch_id) && (
                <button
                  onClick={handleRevertBatch}
                  disabled={isReverting || isSpinning || Boolean(drawsLocked)}
                  className="text-rose-400 hover:text-rose-300 flex items-center gap-1 transition px-2.5 py-1 rounded bg-rose-950/40 border border-rose-800/40"
                  title={drawsLocked ? DRAWS_LOCKED_UI_MESSAGE : 'Revert this batch and atomically restore coupons & prize inventory'}
                >
                  {isReverting ? (
                    <RotateCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <Undo2 className="w-3 h-3" />
                  )}
                  <span>Revert Batch #{activeBatch?.batch_id || scopePreview?.completed_batch?.batch_id}</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* COLUMN 3 (3 Cols): WINNER ANNOUNCEMENT BOARD & LIVE AUDIT */}
        <section className="lg:col-span-3 flex flex-col gap-3 overflow-y-auto pl-1">
          {/* Counters Bar */}
          <div className="grid grid-cols-3 gap-1.5 bg-black/40 border border-white/10 rounded-2xl p-2.5 backdrop-blur-md text-center">
            <div className="bg-white/5 rounded-xl py-1.5 px-1 border border-white/5">
              <div className="text-[10px] text-white/60 uppercase font-semibold">Total</div>
              <div className="text-base font-black text-white">{totalWinnersCount}</div>
            </div>
            <div className="bg-emerald-950/30 rounded-xl py-1.5 px-1 border border-emerald-500/20">
              <div className="text-[10px] text-emerald-400 uppercase font-semibold">Announced</div>
              <div className="text-base font-black text-emerald-300">{announcedCount}</div>
            </div>
            <div className="bg-amber-950/30 rounded-xl py-1.5 px-1 border border-amber-500/20">
              <div className="text-[10px] text-amber-400 uppercase font-semibold">Remaining</div>
              <div className="text-base font-black text-amber-300">{remainingCount}</div>
            </div>
          </div>

          {/* LATEST WINNER SPOTLIGHT CARD */}
          {spotlightWinner ? (
            <div className="bg-gradient-to-b from-[#1b0306] via-black to-[#100002] border-2 border-[#d4af37] rounded-2xl p-4 shadow-[0_0_35px_rgba(212,175,55,0.25)] relative overflow-hidden flex flex-col gap-2.5 animate-in fade-in zoom-in-95 duration-500">
              {/* Top Banner */}
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-gradient-to-r from-[#d4af37] to-[#f5d77f] text-black uppercase tracking-wider flex items-center gap-1">
                  <Trophy className="w-3 h-3 fill-black" />
                  Winner Confirmed
                </span>
                <span className="text-xs font-mono text-[#f5d77f] font-bold">
                  {spotlightWinner.coupon_id}
                </span>
              </div>

              {/* Customer Name */}
              <div>
                <div className="text-[10px] uppercase font-bold text-white/50 tracking-wider">Lucky Winner</div>
                <h4 className="text-lg font-black text-white leading-tight mt-0.5 truncate" title={spotlightWinner.customer_name}>
                  {spotlightWinner.customer_name}
                </h4>
              </div>

              {/* AUTHORITATIVE LOAN NUMBER BOX */}
              <div className="bg-gradient-to-r from-amber-950/60 to-black/80 border border-[#d4af37]/50 rounded-xl p-2.5 flex items-center justify-between">
                <div>
                  <div className="text-[9px] uppercase tracking-wider text-[#f5d77f]/80 font-bold">
                    Official Loan Number
                  </div>
                  <div className="text-sm font-mono font-black text-[#f5d77f] tracking-wider mt-0.5">
                    {spotlightWinner.loan_number || 'LOAN-VERIFIED'}
                  </div>
                </div>
                <div className="p-1.5 rounded-lg bg-[#d4af37]/20 border border-[#d4af37]/40 text-[#f5d77f]">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>

              {/* Shop & Prize Info */}
              <div className="text-xs text-white/70 space-y-1 pt-1 border-t border-white/10">
                <div className="flex items-center justify-between">
                  <span className="text-white/50">Prize:</span>
                  <span className="font-bold text-amber-200 truncate max-w-[150px]">
                    {spotlightWinner.prize_name || currentPrize.name}
                  </span>
                </div>
                {spotlightWinner.shop_name && (
                  <div className="flex items-center justify-between">
                    <span className="text-white/50">Retailer / Shop:</span>
                    <span className="font-medium text-white/90 truncate max-w-[150px]">
                      {spotlightWinner.shop_name}
                    </span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-black/30 border border-white/10 rounded-2xl p-6 text-center text-white/40 flex flex-col items-center justify-center gap-2 min-h-[160px]">
              <Trophy className="w-8 h-8 text-white/20" />
              <div className="text-xs font-semibold">No Winner Announced Yet</div>
              <p className="text-[11px] text-white/30 max-w-[200px]">
                Click "Start Draw & Spin Wheel" to begin the synchronized draw.
              </p>
            </div>
          )}

          {/* ANNOUNCED WINNERS LOG TABLE */}
          <div className="flex-1 bg-black/40 border border-white/10 rounded-2xl p-3 backdrop-blur-md flex flex-col gap-2 min-h-[180px] overflow-hidden">
            <div className="flex items-center justify-between text-xs font-bold text-white/80">
              <span>Revealed Winners ({revealedWinners.length})</span>
              {revealedWinners.length > 0 && (
                <button
                  onClick={handleCopyWinners}
                  className="text-[11px] text-[#f5d77f] hover:text-white flex items-center gap-1 transition"
                  title="Copy full winners list to clipboard"
                >
                  {copiedWinners ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400 font-bold">Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {revealedWinners.length === 0 ? (
                <div className="text-center py-8 text-white/30 text-xs">
                  Winners will appear here as they are revealed.
                </div>
              ) : (
                revealedWinners.map((w: any, idx: number) => (
                  <div
                    key={w.coupon_id || idx}
                    className="p-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/5 text-xs flex flex-col gap-0.5 transition"
                  >
                    <div className="flex items-center justify-between font-bold text-white">
                      <span className="truncate">
                        #{idx + 1} {w.customer_name}
                      </span>
                      <span className="text-[10px] font-mono text-[#f5d77f] shrink-0">
                        {w.coupon_id}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-white/50">
                      <span className="truncate">{w.prize_name}</span>
                      <span className="font-mono text-white/60">
                        {w.loan_number || 'N/A'}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

      </main>
    </div>
  );
}

