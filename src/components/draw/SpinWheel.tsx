import React, { useState, useEffect, useRef, useMemo } from 'react';
import { pluralWord } from '../../utils/plural';
import { PlayCircle, RotateCw } from 'lucide-react';
import LoanNumberSlotMachine from './LoanNumberSlotMachine';
import { fitWheelLabel, pickVisibleSegments, WHEEL_HUB_GAP, WHEEL_RIM_GAP } from './wheelLabels';
// Broadcast-variant styles (draw-tokens.css) are imported by the pages that render it.

export interface WheelSegment {
  id: string;
  couponId: string;
  customerName: string;
  shopName?: string;
  loanNumber?: string | null;
  color: string;
  label?: string;
}

export interface SpinWheelProps {
  segments?: WheelSegment[];
  winningIndex?: number;
  isSpinning?: boolean;
  onSpinEnd?: (winner: WheelSegment) => void;
  prizeName?: string;
  size?: number;
  spinDurationMs?: number;
  // Local epoch ms when the current spin began (converted from server spinStartedAt)
  // so joining/reconnecting devices fast-forward cleanly to land in sync.
  spinStartedAtLocalMs?: number | null;
  // Backward compatibility props:
  prizes?: any[];

  // Manual Trigger & Button Props:
  showSpinButton?: boolean;
  onSpinClick?: () => void | Promise<void>;
  disabled?: boolean;
  spinButtonLabel?: string;
  spinningButtonLabel?: string;
  /** Gifts in this draw: "Revealing winner in Xs" when 1, "Revealing winners in Xs" otherwise. */
  giftCount?: number;
  isPreparing?: boolean;
  preparingText?: string;
  hideWinnerCallout?: boolean;

  // Slot-Machine Loan Number Display Props:
  showSlotMachine?: boolean;
  /** Thar draw only: the slider shows the full loan numbers (see LoanNumberSlotMachine). */
  showFullLoanNumbers?: boolean;
  winningLoanNumber?: string | null;
  candidateLoanNumbers?: string[];
  winnerCustomerName?: string | null;
  slotMachineIdleMessage?: string;

  // Visual Styling Variant
  variant?: 'broadcast' | 'controlRoom' | 'default';

  /** Keep the broadcast wheel dead-center using 1fr | wheel | 1fr tracks when width permits. */
  wheelSymmetric?: boolean;
}

/** Text shown on every wheel segment (auto-fitted between the hub and the rim). */
export const WHEEL_SEGMENT_TEXT = 'Dhanlakshmi Mahaevents';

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

// Broadcast (operator + live audience) skin: a restrained jewel-tone palette with gold separators.
// Visual only: which segment wins and where the wheel stops do not depend on colour.
const BROADCAST_PALETTE = ['#13284d', '#5a1426', '#0f4a3f', '#3b1f5c', '#123d5c', '#5b3a12', '#1b3a6b', '#4a1838'];

export default function SpinWheel({
  segments: propSegments,
  winningIndex: rawWinningIndex = 0,
  isSpinning = false,
  onSpinEnd,
  prizeName,
  size = 500,
  spinDurationMs = 25000,
  spinStartedAtLocalMs = null,
  prizes,
  showSpinButton = false,
  onSpinClick,
  disabled = false,
  spinButtonLabel = 'SPIN TO REVEAL WINNER',
  spinningButtonLabel = 'REVEALING WINNER...',
  giftCount,
  isPreparing = false,
  preparingText = 'PREPARING DRAW...',
  hideWinnerCallout = false,
  showSlotMachine = true,
  showFullLoanNumbers = false,
  winningLoanNumber: propWinningLoanNumber,
  candidateLoanNumbers: propCandidateLoanNumbers,
  winnerCustomerName: propWinnerCustomerName,
  slotMachineIdleMessage = 'READY FOR THE REVEAL',
  variant = 'default',
  wheelSymmetric = false,
}: SpinWheelProps) {
  // Normalize segments (supports new WheelSegment[] or legacy prizes prop)
  const allSegments: WheelSegment[] = (propSegments && propSegments.length > 0)
    ? propSegments
    : (prizes && prizes.length > 0)
      ? prizes.map((p, i) => ({
        id: p.id || String(i),
        couponId: p.id || `P-${i + 1}`,
        customerName: p.name || 'Prize',
        color: p.color || (i % 2 === 0 ? '#b91c1c' : '#1d4ed8')
      }))
      : DEFAULT_SEGMENTS;

  // Readability: at most 16 segments are drawn. The winner is always one of them and the wheel lands
  // on it (its index is mapped into the visible list); onSpinEnd still reports the same segment.
  const { segments, winningIndex } = useMemo(
    () => pickVisibleSegments(allSegments, rawWinningIndex),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [propSegments, prizes, rawWinningIndex],
  );

  const [rotationAngle, setRotationAngle] = useState(0);
  const [internalSpinning, setInternalSpinning] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [hasLanded, setHasLanded] = useState(false);

  const nominalDurationMs = typeof spinDurationMs === 'number' && spinDurationMs > 0 ? spinDurationMs : 25000;
  const durationSec = (nominalDurationMs / 1000).toFixed(1);

  const [countdownSeconds, setCountdownSeconds] = useState<number>(Math.ceil(nominalDurationMs / 1000));
  const [activeCatchUpElapsedMs, setActiveCatchUpElapsedMs] = useState<number>(0);
  const [activeRemainingMs, setActiveRemainingMs] = useState<number>(nominalDurationMs);

  const rotationRef = useRef<number>(0);
  const spinTimerRef = useRef<any>(null);
  const countdownIntervalRef = useRef<any>(null);
  const rafRef = useRef<any>(null);
  const prevSpinningRef = useRef<boolean>(false);
  const onSpinEndRef = useRef(onSpinEnd);
  const segmentsRef = useRef(segments);
  const spinStartedAtLocalRef = useRef<number | null>(spinStartedAtLocalMs ?? null);

  onSpinEndRef.current = onSpinEnd;
  segmentsRef.current = segments;
  spinStartedAtLocalRef.current = spinStartedAtLocalMs ?? null;

  const isBroadcast = variant === 'broadcast';
  const numSlices = segments.length;
  const sliceAngle = 360 / numSlices;

  // Reset landed state when changing target winner or prize before spinning
  useEffect(() => {
    if (!isSpinning) {
      setHasLanded(false);
      setInternalSpinning(false);
      setIsTransitioning(false);
      setActiveCatchUpElapsedMs(0);
      setActiveRemainingMs(nominalDurationMs);
      setCountdownSeconds(Math.ceil(nominalDurationMs / 1000));
    }
  }, [winningIndex, prizeName, propSegments, isSpinning, nominalDurationMs]);

  // Trigger spin when isSpinning switches to true
  useEffect(() => {
    if (isSpinning && !prevSpinningRef.current) {
      const startedLocal = spinStartedAtLocalRef.current;
      const rawElapsed = startedLocal != null && Number.isFinite(startedLocal)
        ? Math.max(0, Date.now() - startedLocal)
        : 0;
      const clampedElapsed = Math.min(nominalDurationMs, rawElapsed);
      const durationMs = Math.max(0, nominalDurationMs - clampedElapsed);

      setHasLanded(false);
      setActiveCatchUpElapsedMs(clampedElapsed);
      setActiveRemainingMs(durationMs);

      const targetIdx = Math.max(0, Math.min(winningIndex ?? 0, segments.length - 1));

      // Top pointer is at 12 o'clock (0 degrees).
      // Center of winning slice is at: targetIdx * sliceAngle + sliceAngle / 2.
      // Rotating clockwise by (360 - winningSliceCenter) brings it to 0 degrees.
      const winningSliceCenter = targetIdx * sliceAngle + sliceAngle / 2;
      const targetOffset = 360 - winningSliceCenter;

      // For a dramatic spin, use high revolution count scaled to the nominal duration
      // so all synced devices follow the exact same cubic-bezier curve.
      const fullRevolutions = Math.max(10, Math.round((nominalDurationMs / 1000) * 1.6));
      const extraSpins = 360 * fullRevolutions;
      const currentRot = rotationRef.current;
      const delta = ((targetOffset - (currentRot % 360)) + 360) % 360;
      const finalRotation = currentRot + extraSpins + delta;

      rotationRef.current = finalRotation;

      if (spinTimerRef.current) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }

      if (durationMs <= 0) {
        // Spin has already elapsed on the server clock: snap directly to the landed angle.
        setIsTransitioning(false);
        setInternalSpinning(false);
        setRotationAngle(finalRotation);
        setCountdownSeconds(0);
        setHasLanded(true);
        spinTimerRef.current = setTimeout(() => {
          const winningSeg = segmentsRef.current[targetIdx];
          if (winningSeg && onSpinEndRef.current) {
            onSpinEndRef.current(winningSeg);
          }
          spinTimerRef.current = null;
        }, durationMs);
      } else {
        setInternalSpinning(true);

        // Initialize real-time countdown timer based on remaining ms
        const startTime = Date.now();
        const initialSec = Math.ceil(durationMs / 1000);
        setCountdownSeconds(initialSec);

        countdownIntervalRef.current = setInterval(() => {
          const elapsed = Date.now() - startTime;
          const remaining = Math.max(0, Math.ceil((durationMs - elapsed) / 1000));
          setCountdownSeconds(remaining);
        }, 250);

        // Use requestAnimationFrame so the browser paints the starting frame before starting transition
        rafRef.current = requestAnimationFrame(() => {
          setIsTransitioning(true);
          setRotationAngle(finalRotation);
        });

        // Duration matches remaining spin duration so synchronized screens finish together
        spinTimerRef.current = setTimeout(() => {
          if (countdownIntervalRef.current) {
            clearInterval(countdownIntervalRef.current);
            countdownIntervalRef.current = null;
          }
          setCountdownSeconds(0);
          setIsTransitioning(false);
          setActiveCatchUpElapsedMs(0);
          setInternalSpinning(false);
          setHasLanded(true);
          const winningSeg = segmentsRef.current[targetIdx];
          if (winningSeg && onSpinEndRef.current) {
            onSpinEndRef.current(winningSeg);
          }
          spinTimerRef.current = null;
        }, durationMs);
      }
    } else if (!isSpinning && prevSpinningRef.current) {
      if (spinTimerRef.current) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setInternalSpinning(false);
      setIsTransitioning(false);
      setActiveCatchUpElapsedMs(0);
      setActiveRemainingMs(nominalDurationMs);
      setCountdownSeconds(Math.ceil(nominalDurationMs / 1000));
    }

    prevSpinningRef.current = isSpinning;

    return () => {
      if (spinTimerRef.current) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isSpinning, winningIndex, sliceAngle, segments.length, nominalDurationMs]);

  // Clean up timers on component unmount
  useEffect(() => {
    return () => {
      if (spinTimerRef.current) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  // SVG dimensions
  const center = 250;
  const radius = 226;

  // Generate SVG path for a circular pie sector
  const getSectorPath = (index: number) => {
    // 0 deg is at 12 o'clock (-90 in Cartesian)
    const startDeg = index * sliceAngle;
    const endDeg = (index + 1) * sliceAngle;
    const startRad = (startDeg - 90) * (Math.PI / 180);
    const endRad = (endDeg - 90) * (Math.PI / 180);

    const x1 = center + radius * Math.cos(startRad);
    const y1 = center + radius * Math.sin(startRad);
    const x2 = center + radius * Math.cos(endRad);
    const y2 = center + radius * Math.sin(endRad);

    const largeArc = sliceAngle > 180 ? 1 : 0;
    return `M ${center} ${center} L ${x1.toFixed(3)} ${y1.toFixed(3)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(3)} ${y2.toFixed(3)} Z`;
  };

  const targetIdx = Math.max(0, Math.min(winningIndex ?? 0, segments.length - 1));
  const activeWinner = hasLanded ? segments[targetIdx] : null;

  const effectiveWinningLoanNumber = propWinningLoanNumber !== undefined
    ? propWinningLoanNumber
    : (segments[targetIdx]?.loanNumber || null);

  const effectiveCandidateLoanNumbers = propCandidateLoanNumbers && propCandidateLoanNumbers.length > 0
    ? propCandidateLoanNumbers
    : allSegments.map(s => s.loanNumber).filter((num): num is string => Boolean(num));

  const effectiveWinnerCustomerName = propWinnerCustomerName !== undefined
    ? propWinnerCustomerName
    : (segments[targetIdx]?.customerName || null);

  const handleSpinButtonClick = async () => {
    if (disabled || internalSpinning || isPreparing) return;
    if (onSpinClick) {
      try {
        await onSpinClick();
      } catch (err) {
        console.error('Error in onSpinClick:', err);
      }
    }
  };

  // Broadcast pointer + medallion scale with the wheel (46x58 pointer and 96px medallion at 500px).
  const pointerW = Math.round(Math.min(60, Math.max(30, size * 0.092)));
  const pointerH = Math.round((pointerW * 58) / 46);
  const medallionPx = Math.round(Math.min(112, Math.max(56, size * 0.19)));
  // Centre hub radius in wheel units (labels start outside it). Non-broadcast medallion is up to 96px.
  const hubRadiusUnits = (((isBroadcast ? medallionPx : 96) / 2 + 4) * 500) / Math.max(1, size);

  const showRightRail = isBroadcast && showSlotMachine;

  return (
    <div
      className="flex flex-col items-center select-none relative w-full overflow-visible"
      data-wheel-layout={showRightRail ? 'side-rail' : 'stack'}
    >
      {/* Broadcast row: centered spinning wheel flanked symmetrically by LEFT and RIGHT vertical loan-number reels */}
      <div
        data-wheel-row=""
        className={
          showRightRail
            ? (wheelSymmetric
              ? 'grid items-center w-full pt-7 sm:pt-8'
              : 'flex flex-row items-center justify-center max-w-full pt-7 sm:pt-8')
            : 'flex flex-col items-center justify-center pt-7 sm:pt-8'
        }
        style={
          showRightRail
            ? (wheelSymmetric
              ? { gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', columnGap: 'clamp(20px, 2.6vw, 44px)' }
              : { gap: 'clamp(8px, 1.8vw, 24px)' })
            : undefined
        }
      >
        {showRightRail && (
          <div
            data-wheel-rail-left=""
            className={wheelSymmetric ? 'justify-self-end shrink-0 z-20' : 'shrink-0 z-20'}
          >
            <LoanNumberSlotMachine
              winningLoanNumber={effectiveWinningLoanNumber}
              candidateLoanNumbers={effectiveCandidateLoanNumbers}
              isSpinning={internalSpinning || isSpinning}
              spinDurationMs={activeRemainingMs}
              hasLanded={hasLanded}
              winnerCustomerName={effectiveWinnerCustomerName}
              idleMessage={slotMachineIdleMessage}
              variant="broadcast"
              vertical
              side="left"
              rollDirection="up"
              showFullLoanNumbers={showFullLoanNumbers}
            />
          </div>
        )}

        {/* Main Container */}
        <div
          data-wheel-box
          className="relative shrink-0 justify-self-center"
          style={{ width: `${size}px`, height: `${size}px`, maxWidth: showRightRail ? '72vw' : '85vw', maxHeight: '85vw' }}
        >
          {/* Outer Circular Frame */}
          {variant === 'broadcast' ? (
            <div
              className="absolute inset-[-18px] rounded-full flex items-center justify-center"
              style={{
                background: 'conic-gradient(from 210deg, #fbf1d6, #c5932f 18%, #f4dfa4 32%, #9f7420 50%, #ebc874 68%, #c5932f 84%, #fbf1d6)',
                boxShadow: '0 0 0 1px rgba(0,0,0,0.6), 0 0 60px rgba(220,174,76,0.28), 0 30px 80px rgba(0,0,0,0.6)',
              }}
            >
              {/* Inner dark bezel the studs sit on */}
              <div className="absolute inset-[6px] rounded-full" style={{ background: 'radial-gradient(circle, #0b1222 70%, #04060c 100%)', boxShadow: 'inset 0 0 18px rgba(0,0,0,0.85)' }} />
              {/* 24 gold studs; they brighten while spinning (no per-frame animation) */}
              {Array.from({ length: 24 }).map((_, i) => (
                <div
                  key={i}
                  className="absolute w-2.5 h-2.5 rounded-full"
                  style={{
                    background: 'radial-gradient(circle at 35% 30%, #fffaf0, #ebc874 45%, #9f7420)',
                    boxShadow: internalSpinning ? '0 0 10px rgba(255,224,150,0.95)' : '0 0 4px rgba(220,174,76,0.45)',
                    transform: `rotate(${i * 15}deg) translateY(-${size / 2 + 6}px)`,
                    transition: 'box-shadow 400ms ease',
                  }}
                />
              ))}
            </div>
          ) : (
            <div className="absolute inset-[-14px] rounded-full border-4 border-[#3a200a] bg-[#140802] shadow-[0_0_50px_rgba(212,175,55,0.4)] flex items-center justify-center">
              {Array.from({ length: 24 }).map((_, i) => (
                <div
                  key={i}
                  className={`absolute w-3.5 h-3.5 rounded-full shadow-md transition-all ${internalSpinning ? 'animate-ping' : ''
                    }`}
                  style={{
                    backgroundColor: i % 2 === 0 ? '#fde047' : '#ef4444',
                    boxShadow: i % 2 === 0 ? '0 0 10px #fde047' : '0 0 10px #ef4444',
                    transform: `rotate(${i * 15}deg) translateY(-${size / 2 + 5}px)`,
                    animationDuration: '0.6s',
                    animationDelay: `${i * 0.04}s`,
                  }}
                />
              ))}
            </div>
          )}

          {/* Top Pointer (Arrow at 12 o'clock) */}
          {variant === 'broadcast' ? (
            <div className="absolute left-1/2 -translate-x-1/2 z-10 flex flex-col items-center pointer-events-none" style={{ top: -Math.round(pointerH * 0.62) }}>
              {/* Sculpted gold pointer: gentle tick while the wheel turns */}
              <svg
                width={pointerW}
                height={pointerH}
                viewBox="0 0 46 58"
                className={internalSpinning ? 'dl-pointer-tick' : ''}
                style={{ filter: 'drop-shadow(0 6px 10px rgba(0,0,0,0.8))', transformOrigin: '23px 12px' }}
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="dlPointerGold" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#fffaf0" />
                    <stop offset="45%" stopColor="#ebc874" />
                    <stop offset="100%" stopColor="#9f7420" />
                  </linearGradient>
                </defs>
                <path d="M23 56 L4 16 A20 20 0 1 1 42 16 Z" fill="url(#dlPointerGold)" stroke="#2a1c05" strokeWidth="2" strokeLinejoin="round" />
                <circle cx="23" cy="16" r="7" fill="#0b1222" stroke="#fbf1d6" strokeWidth="2.5" />
              </svg>
            </div>
          ) : (
            <div className="absolute -top-7 sm:-top-8 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center pointer-events-none">
              <div className="px-2 py-0.5 rounded-full bg-neutral-900/90 border border-amber-400/60 text-[9px] font-black uppercase tracking-wider text-amber-300 shadow-md mb-0.5 flex items-center gap-1">
                <span>↷</span>
                <span>Spin</span>
              </div>
              <div
                className={`w-0 h-0 border-l-[14px] border-l-transparent border-r-[14px] border-r-transparent border-t-[26px] drop-shadow-[0_4px_6px_rgba(0,0,0,0.6)] filter transition-transform ${internalSpinning ? 'animate-[bounce_0.25s_infinite]' : ''
                  }`}
                style={{
                  borderTopColor: '#dc2626',
                }}
              />
              <div className="w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-white shadow-md -mt-5"></div>
            </div>
          )}

          {/* The Rotating Wheel */}
          <div
            className={`w-full h-full rounded-full overflow-hidden relative ${isBroadcast ? 'border-[3px] border-[#ebc874]' : 'border-4 border-[#C79A3B]'} shadow-[inset_0_0_50px_rgba(0,0,0,0.7)]`}
            style={{
              transform: `rotate(${rotationAngle}deg)`,
              transition: isTransitioning ? `transform ${durationSec}s cubic-bezier(0.12, 0.8, 0.2, 1)` : 'none',
              transitionDelay: isTransitioning && activeCatchUpElapsedMs > 0 ? `-${(activeCatchUpElapsedMs / 1000).toFixed(3)}s` : '0s',
              filter: internalSpinning && !isBroadcast ? 'blur(0.8px)' : 'none',
              willChange: 'transform',
            }}
          >
            <svg viewBox="0 0 500 500" className="w-full h-full">
              <defs>
                <radialGradient id="wheelCenterShine" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="rgba(255,255,255,0.4)" />
                  <stop offset="60%" stopColor="rgba(255,255,255,0)" />
                  <stop offset="100%" stopColor="rgba(0,0,0,0.5)" />
                </radialGradient>
                <linearGradient id="goldRim" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#fae084" />
                  <stop offset="50%" stopColor="#c79a3b" />
                  <stop offset="100%" stopColor="#8c6014" />
                </linearGradient>
              </defs>

              {/* Slices */}
              {segments.map((segment, i) => {
                const isWinnerSegment = hasLanded && i === winningIndex;
                const midAngle = i * sliceAngle + sliceAngle / 2;

                // Every segment shows the organiser's name (display only: which segment wins and where the
                // wheel stops are unchanged). Loan numbers roll in the slot panel instead.
                const segmentLabel = WHEEL_SEGMENT_TEXT;
                const fit = fitWheelLabel({
                  label: segmentLabel,
                  name: null,
                  sliceDeg: sliceAngle,
                  rInner: hubRadiusUnits + WHEEL_HUB_GAP,
                  rOuter: radius - WHEEL_RIM_GAP,
                  pxPerUnit: size / 500,
                });

                return (
                  <g key={segment.id || i}>
                    <path
                      d={getSectorPath(i)}
                      fill={isBroadcast ? BROADCAST_PALETTE[i % BROADCAST_PALETTE.length] : segment.color}
                      stroke={isWinnerSegment ? (isBroadcast ? '#fbf1d6' : '#fde047') : isBroadcast ? 'rgba(235,200,116,0.55)' : 'rgba(255,255,255,0.3)'}
                      strokeWidth={isWinnerSegment ? '4' : '1.5'}
                      className={isWinnerSegment ? (isBroadcast ? 'dl-win-glow' : 'filter drop-shadow-[0_0_15px_#fde047]') : ''}
                    />
                    {isWinnerSegment && isBroadcast && (
                      <path d={getSectorPath(i)} fill="rgba(251,241,214,0.16)" pointerEvents="none" />
                    )}

                    {/* Slice label: along the slice centre line, from the hub outward, ending inside the rim */}
                    <g transform={`rotate(${midAngle}, ${center}, ${center})`}>
                      <g transform={`translate(${center}, ${center}) rotate(-90)`} className="dl-wheel-label" data-slice-deg={sliceAngle.toFixed(3)}>
                        <text
                          x={radius - WHEEL_RIM_GAP}
                          y={fit.loanY}
                          textAnchor="end"
                          dominantBaseline="central"
                          fill="#ffffff"
                          fontWeight="900"
                          fontSize={fit.fontSize}
                          letterSpacing="0.04em"
                          style={{ textShadow: '0 2px 4px rgba(0,0,0,0.9)' }}
                        >
                          {segmentLabel}
                        </text>
                        {fit.name && (
                          <text
                            x={radius - WHEEL_RIM_GAP}
                            y={fit.nameY}
                            textAnchor="end"
                            dominantBaseline="central"
                            fill={isBroadcast ? '#f4dfa4' : '#fef08a'}
                            fontWeight="700"
                            fontSize={fit.nameFontSize}
                            letterSpacing="0.02em"
                            style={{ textShadow: '0 1px 3px rgba(0,0,0,0.9)' }}
                          >
                            {fit.name}
                          </text>
                        )}
                      </g>
                    </g>
                  </g>
                );
              })}

              {/* 3D Lighting and Shadow Overlay */}
              <circle cx={center} cy={center} r={radius} fill="url(#wheelCenterShine)" pointerEvents="none" />
            </svg>

            {/* Center Medallion (Official BJ Dhanlakshmi Logo) */}
            <div style={isBroadcast ? { width: medallionPx, height: medallionPx } : undefined} className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 ${isBroadcast ? '' : 'w-20 h-20 sm:w-24 sm:h-24'} rounded-full bg-gradient-to-br from-[#ffec99] via-[#C79A3B] to-[#7c5415] ${isBroadcast ? 'border-[3px] border-[#fbf1d6]' : 'border-4 border-white'} shadow-[0_0_25px_rgba(0,0,0,0.85)] z-20 flex items-center justify-center pointer-events-none select-none`}>
              <div style={isBroadcast ? { width: Math.round(medallionPx * 0.67), height: Math.round(medallionPx * 0.67) } : undefined} className={`${isBroadcast ? '' : 'w-14 h-14 sm:w-16 sm:h-16'} rounded-full bg-white border-2 border-[#C79A3B] flex items-center justify-center p-1.5 shadow-[inset_0_2px_4px_rgba(0,0,0,0.2)] overflow-hidden`}>
                <img
                  src="/logo_dhanlakshmi_transparent.png"
                  alt="BJ Dhanlakshmi Mahaevents"
                  className="w-full h-full object-contain filter drop-shadow-xs"
                  referrerPolicy="no-referrer"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Broadcast: right vertical rolling loan-number reel flanking the wheel */}
        {isBroadcast ? (
          <>
            {showSlotMachine && (
              <div
                data-wheel-rail=""
                data-wheel-slot=""
                className={wheelSymmetric ? 'justify-self-start shrink-0 z-20' : 'shrink-0 z-20'}
              >
                <LoanNumberSlotMachine
                  winningLoanNumber={effectiveWinningLoanNumber}
                  candidateLoanNumbers={effectiveCandidateLoanNumbers}
                  isSpinning={internalSpinning || isSpinning}
                  spinDurationMs={activeRemainingMs}
                  hasLanded={hasLanded}
                  winnerCustomerName={effectiveWinnerCustomerName}
                  idleMessage={slotMachineIdleMessage}
                  variant="broadcast"
                  vertical
                  side="right"
                  rollDirection="down"
                  showFullLoanNumbers={showFullLoanNumbers}
                />
              </div>
            )}
          </>
        ) : null}
      </div>

      {isBroadcast ? (
        <div data-wheel-under className="mt-7 sm:mt-8 inline-flex flex-col items-center z-20 max-w-full">
          <div
            id="wheel-countdown-badge"
            aria-hidden={!internalSpinning}
            className={`px-4 py-1.5 rounded-full flex items-center justify-center gap-3${internalSpinning ? '' : ' invisible'}`}
            style={{
              padding: '10px 26px',
              background: 'linear-gradient(180deg, rgba(16,26,47,0.95), rgba(7,11,22,0.95))',
              border: '1px solid rgba(220,174,76,0.45)',
              boxShadow: '0 10px 30px rgba(0,0,0,0.5), 0 0 24px rgba(220,174,76,0.18)',
              color: '#f4dfa4',
              fontFamily: "'Montserrat', 'DL Devanagari', system-ui, sans-serif",
              fontWeight: 800,
              fontSize: 20,
              letterSpacing: '0.08em',
              whiteSpace: 'nowrap',
            }}
          >
            <span className="w-2.5 h-2.5 rounded-full bg-[#ebc874] animate-pulse" />
            <span>Revealing {pluralWord(giftCount ?? 2, 'winner', 'winners')} in <span style={{ fontVariantNumeric: 'tabular-nums', color: '#fffaf0' }}>{countdownSeconds}</span>s</span>
          </div>
        </div>
      ) : (
        <>
          {/* 25-Second Countdown Status Badge during animation */}
          {internalSpinning && (
            <div
              id="wheel-countdown-badge"
              className="mt-8 sm:mt-9 px-4 py-1.5 bg-black/85 border border-[#C79A3B] rounded-full text-amber-300 font-black text-xs sm:text-sm tracking-widest shadow-[0_0_15px_rgba(212,175,55,0.4)] animate-pulse flex items-center gap-2 z-20"
            >
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
              <span>Revealing {pluralWord(giftCount ?? 2, 'winner', 'winners')} in {countdownSeconds}s</span>
            </div>
          )}

          {/* Compact Gold Action Button Centered Directly Below the Wheel */}
          {showSpinButton && (
            <div className={`${internalSpinning ? 'mt-3 sm:mt-4' : 'mt-10 sm:mt-11'} flex flex-col items-center justify-center z-20 w-full px-4`}>
              <button
                id="wheel-spin-button"
                type="button"
                onClick={handleSpinButtonClick}
                disabled={disabled || internalSpinning || isPreparing}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 sm:gap-2.5 bg-gradient-to-r from-[#C79A3B] via-[#E5B54F] to-[#C79A3B] hover:brightness-110 active:scale-95 text-[#071426] font-extrabold px-5 sm:px-7 py-2.5 sm:py-3 rounded-full text-xs sm:text-sm shadow-[0_4px_18px_rgba(199,154,59,0.35)] transition-all hover:scale-[1.03] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer uppercase tracking-wider border border-[#fff3cd] whitespace-nowrap"
              >
                {internalSpinning ? (
                  <>
                    <RotateCw className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[#071426] animate-spin shrink-0" />
                    <span className="leading-none">{spinningButtonLabel || 'REVEALING WINNER...'}</span>
                  </>
                ) : isPreparing ? (
                  <>
                    <RotateCw className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[#071426] animate-spin shrink-0" />
                    <span className="leading-none">{preparingText || 'PREPARING DRAW...'}</span>
                  </>
                ) : (
                  <>
                    <PlayCircle className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[#071426] shrink-0" />
                    <span className="leading-none">{spinButtonLabel || 'SPIN TO REVEAL WINNER'}</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* 3. Slot-Machine Loan Number Display - Positioned Strictly Below Wheel and Spin Button */}
          {showSlotMachine && (
            <div className="w-full max-w-lg mt-4 sm:mt-5 px-2 sm:px-4 z-20">
              <LoanNumberSlotMachine
                winningLoanNumber={effectiveWinningLoanNumber}
                candidateLoanNumbers={effectiveCandidateLoanNumbers}
                isSpinning={internalSpinning || isSpinning}
                spinDurationMs={activeRemainingMs}
                hasLanded={hasLanded}
                winnerCustomerName={effectiveWinnerCustomerName}
                idleMessage={slotMachineIdleMessage}
                variant="default"
                showFullLoanNumbers={showFullLoanNumbers}
              />
            </div>
          )}

          {/* Real-time Status or Winner Callout (only in default/controlRoom mode) */}
          {hasLanded && activeWinner && !hideWinnerCallout && (
            <div className="mt-6 px-6 py-3 bg-gradient-to-r from-emerald-600 to-emerald-700 border-2 border-emerald-300 rounded-2xl text-white font-black shadow-[0_0_25px_rgba(16,185,129,0.5)] animate-in zoom-in duration-500 flex flex-col items-center text-center max-w-md w-full">
              <span className="text-xs uppercase tracking-widest text-emerald-200">Winner Selected!</span>
              <span className="text-xl tracking-wide text-yellow-300 mt-0.5">{activeWinner.customerName}</span>
              <div className="flex flex-wrap items-center justify-center gap-2 mt-1.5 text-xs font-mono font-bold">
                <span className="bg-black/30 px-2.5 py-0.5 rounded border border-white/20 text-white">
                  Coupon: {activeWinner.couponId}
                </span>
                <span className="bg-amber-400/20 px-2.5 py-0.5 rounded border border-amber-300/40 text-amber-200">
                  {activeWinner.loanNumber && String(activeWinner.loanNumber).trim()
                    ? `Loan No: ${String(activeWinner.loanNumber).trim()}`
                    : 'Loan No: Not Available'}
                </span>
              </div>
              {prizeName && (
                <span className="text-xs text-emerald-100 font-semibold mt-1">
                  Won: {prizeName}
                </span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
