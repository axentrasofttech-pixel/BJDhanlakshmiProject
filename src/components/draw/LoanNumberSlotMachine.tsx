import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ShieldCheck, Sparkles, CheckCircle2, RotateCw, AlertCircle } from 'lucide-react';
import { maskLoanNumber } from '../../utils/maskLoanNumber';

/**
 * Idle text that always fits its row: shown at its normal size, and scaled down only when it would
 * otherwise be cut off (e.g. "READY FOR THE REVEAL" in a narrow panel).
 */
function FitIdleText({ text, className }: { text: string; className: string }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const box = boxRef.current;
    const el = textRef.current;
    if (!box || !el) return;
    const fit = () => {
      const avail = box.clientWidth;
      const need = el.scrollWidth;
      setScale(need > 0 && avail > 0 && need > avail ? Math.max(0.5, avail / need) : 1);
    };
    fit();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(box);
    window.addEventListener('resize', fit);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [text]);
  return (
    <div ref={boxRef} className="w-full min-w-0 flex items-center justify-center overflow-hidden">
      <span
        ref={textRef}
        data-testid="slot-idle-text"
        className={`${className} whitespace-nowrap inline-block`}
        style={scale < 1 ? { transform: `scale(${scale})`, transformOrigin: 'center' } : undefined}
      >
        {text}
      </span>
    </div>
  );
}

/** True when the wheel's loan numbers came unmasked (Thar draw only): none ends in the XXXX mask. */
export function isFullLoanList(list: unknown[] | null | undefined): boolean {
  const vals = (list || []).map((v) => String(v ?? '').trim()).filter(Boolean);
  return vals.length > 0 && vals.every((v) => v.length > 4 && !/X{4}$/i.test(v));
}

export interface LoanNumberSlotMachineProps {
  /**
   * The authoritative loan number of the winner selected and persisted by the backend.
   * Null/undefined if not yet determined or if no winner exists.
   */
  winningLoanNumber?: string | null;

  /**
   * Eligible candidate loan numbers to cycle through during the vertical reel animation.
   * Derived strictly from eligible draw segments/participants.
   */
  candidateLoanNumbers?: string[];

  /**
   * Thar draw only: show FULL loan numbers (the caller knows it is the Thar draw). Takes effect only
   * when every candidate really arrived unmasked (the server unmasks only the Thar wheel); otherwise
   * everything stays masked.
   */
  showFullLoanNumbers?: boolean;

  /**
   * Whether the lucky draw spin animation is currently active.
   * Synchronized directly with the wheel's `isSpinning` state.
   */
  isSpinning?: boolean;

  /**
   * Total animation duration in milliseconds.
   * Defaults to 25,000ms to match the 25-second wheel spin.
   */
  spinDurationMs?: number;

  /**
   * Whether the draw has completed / winner has landed.
   * When true on initial mount (e.g. reload or viewing completed draw), stays stationary without spinning.
   */
  hasLanded?: boolean;

  /**
   * Optional customer name associated with the winning loan number.
   */
  winnerCustomerName?: string | null;

  /**
   * Optional custom label for idle stationary state before spinning.
   * Defaults to 'READY FOR THE REVEAL'.
   */
  idleMessage?: string;

  /**
   * Optional CSS class override for the outer cabinet wrapper.
   */
  className?: string;

  /**
   * Optional visual variant: 'broadcast' for cinema-grade projector LED screen,
   * 'default' for standard control room display.
   */
  variant?: 'broadcast' | 'default';

  /**
   * Optional custom label for empty/no-winner state.
   */
  emptyMessage?: string;

  /**
   * Slim strip: only the one-row reel window (44px high, no cabinet header / footer), used under the
   * countdown pill of the broadcast wheel screens.
   */
  strip?: boolean;

  /**
   * Vertical side rail: tall vertical 5-row loan-number rolling display placed on LEFT or RIGHT side
   * of the broadcast wheel, aligned horizontally with the wheel.
   */
  vertical?: boolean;
  /** Which side of the wheel this vertical reel sits on ('left' | 'right'). */
  side?: 'left' | 'right';
  /** Continuous vertical rolling direction while spinning ('up' | 'down'). */
  rollDirection?: 'up' | 'down';
}

/**
 * Deduplicates formatted candidate loan numbers while preserving order, then partitions them strictly
 * by side (even indices -> left, odd indices -> right) so the left and right reels never overlap.
 */
export function partitionVerticalReelCandidates(
  candidates: string[],
  fallbackWinner: string | null,
  side: 'left' | 'right'
): string[] {
  const uniquePool: string[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (item && !seen.has(item)) {
      seen.add(item);
      uniquePool.push(item);
    }
  }
  if (uniquePool.length === 0 && fallbackWinner) {
    uniquePool.push(fallbackWinner);
  }
  return uniquePool.filter((_, idx) => (side === 'left' ? idx % 2 === 0 : idx % 2 === 1));
}

/**
 * Builds one seamless vertical cycle for a single side reel without repeating a loan number inside
 * the 5-row viewport: when a side has 2..5 unique numbers, spaces them across 6 slots (> 5 rows).
 */
function buildVerticalReelCycle(sidePool: string[]): (string | null)[] {
  if (sidePool.length <= 1) return sidePool;
  if (sidePool.length >= 6) return sidePool;
  const slots: (string | null)[] = Array(6).fill(null);
  sidePool.forEach((item, idx) => {
    slots[Math.floor((idx * 6) / sidePool.length)] = item;
  });
  return slots;
}

const VERTICAL_REEL_SEC_PER_ROW = 0.068;

/**
 * Builds the sequence of loan numbers on the vertical slot reel strip.
 * The starting item is strictly the neutral idleMessage ("READY FOR THE REVEAL").
 * Intermediate items cycle candidate loan numbers during spin.
 * The final landing item is guaranteed to be the exact authoritative winningLoanNumber.
 */
function generateReelStrip(
  winningLoanNumber: string | null | undefined,
  candidates: string[],
  idleMessage: string = 'READY FOR THE REVEAL',
  emptyMessage: string = 'NO ELIGIBLE LOAN NUMBER',
  targetItemCount: number = 54
): string[] {
  const cleanWinner = winningLoanNumber && String(winningLoanNumber).trim() ? String(winningLoanNumber).trim() : null;
  const cleanCandidates = candidates
    .map(c => (c ? String(c).trim() : ''))
    .filter((c): c is string => Boolean(c));

  const items: string[] = [];

  // Item 0: Idle stationary position displayed before spin begins
  items.push(idleMessage);

  // Pool of candidate loan numbers
  const pool = cleanCandidates.length > 0
    ? cleanCandidates
    : (cleanWinner ? [cleanWinner] : []);

  if (pool.length > 0) {
    // Fill intermediate scrolling items
    for (let i = 1; i < targetItemCount - 1; i++) {
      items.push(pool[i % pool.length]);
    }

    // Final stopping item (index targetItemCount - 1) is ALWAYS the authoritative backend winner
    if (cleanWinner) {
      items.push(cleanWinner);
    } else {
      items.push(pool[pool.length - 1] || emptyMessage);
    }
  } else if (cleanWinner) {
    for (let i = 1; i < targetItemCount - 1; i++) {
      items.push(cleanWinner);
    }
    items.push(cleanWinner);
  } else {
    // Both cleanWinner and candidates are empty: final stop is emptyMessage
    items.push(emptyMessage);
  }

  return items;
}

export default function LoanNumberSlotMachine({
  winningLoanNumber,
  candidateLoanNumbers = [],
  isSpinning = false,
  spinDurationMs = 25000,
  hasLanded: propHasLanded = false,
  winnerCustomerName,
  idleMessage = 'READY FOR THE REVEAL',
  className = '',
  emptyMessage = 'NO ELIGIBLE LOAN NUMBER',
  variant = 'default',
  showFullLoanNumbers = false,
  strip = false,
  vertical = false,
  side = 'right',
  rollDirection,
}: LoanNumberSlotMachineProps) {
  // Loan numbers are shown MASKED (last 4 hidden; masking twice is a no-op), except in the Thar draw:
  // the caller opts in AND the wheel arrived with full loan numbers (server: revealTharLoans, Thar only),
  // so the reel rolls and stops on the full numbers. Any masked candidate -> everything masked.
  const showFull = useMemo(() => showFullLoanNumbers && isFullLoanList(candidateLoanNumbers), [showFullLoanNumbers, candidateLoanNumbers]);
  const shown = (v: unknown) => (showFull ? String(v ?? '').trim() : maskLoanNumber(v));
  const cleanWinner = winningLoanNumber && String(winningLoanNumber).trim() ? shown(winningLoanNumber) : null;
  const maskedCandidates = useMemo(
    () => (candidateLoanNumbers || []).map((c) => (showFull ? String(c ?? '').trim() : maskLoanNumber(c))).filter(Boolean),
    [candidateLoanNumbers, showFull]
  );
  const durationMs = typeof spinDurationMs === 'number' && spinDurationMs > 0 ? spinDurationMs : 25000;

  // Reduced motion preference check
  const prefersReducedMotion = typeof window !== 'undefined'
    && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Construct the reel items strip
  const reelItems = useMemo(() => {
    return generateReelStrip(cleanWinner, maskedCandidates, idleMessage, emptyMessage, 54);
  }, [cleanWinner, maskedCandidates, idleMessage, emptyMessage]);

  const isEmpty = !cleanWinner && maskedCandidates.length === 0;

  // Track target index on the strip (0 is idleMessage, reelItems.length - 1 is the winning item)
  const [targetIndex, setTargetIndex] = useState<number>(() => {
    if (propHasLanded) {
      return Math.max(0, reelItems.length - 1);
    }
    return 0; // Starts at index 0 (idleMessage: "READY FOR THE REVEAL")
  });

  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [internalLanded, setInternalLanded] = useState<boolean>(Boolean(propHasLanded));

  const prevSpinningRef = useRef<boolean>(false);
  const spinTimerRef = useRef<any>(null);
  const rafRef = useRef<any>(null);

  // Sync propHasLanded updates
  useEffect(() => {
    if (propHasLanded) {
      setInternalLanded(true);
      if (reelItems.length > 0) {
        setTargetIndex(reelItems.length - 1);
        setIsTransitioning(false);
      }
    }
  }, [propHasLanded, reelItems.length]);

  // Handle spin trigger synchronized with lucky draw wheel
  useEffect(() => {
    // 1. Draw begins spinning
    if (isSpinning && !prevSpinningRef.current) {
      setInternalLanded(false);

      if (reelItems.length > 1) {
        // Reset to initial stationary index without animation first
        setTargetIndex(0);
        setIsTransitioning(false);

        if (prefersReducedMotion) {
          // If reduced motion is requested, jump directly to winner without spinning
          setTargetIndex(reelItems.length - 1);
          setInternalLanded(true);
        } else {
          // Paint initial frame then start smooth decelerating transition
          rafRef.current = requestAnimationFrame(() => {
            setIsTransitioning(true);
            setTargetIndex(reelItems.length - 1);
          });

          // End transition when duration expires
          spinTimerRef.current = setTimeout(() => {
            setIsTransitioning(false);
            setInternalLanded(true);
            spinTimerRef.current = null;
          }, durationMs);
        }
      } else {
        // Only 1 or 0 items
        setInternalLanded(true);
      }
    } else if (!isSpinning && prevSpinningRef.current) {
      // 2. Draw stopped or interrupted externally
      if (spinTimerRef.current) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setIsTransitioning(false);
      setInternalLanded(true);
      if (reelItems.length > 0) {
        setTargetIndex(reelItems.length - 1);
      }
    }

    prevSpinningRef.current = isSpinning;
    // No cleanup here: this effect also re-runs mid-spin (e.g. the remaining duration is recomputed right
    // after the spin starts), and cancelling the pending frame then left the reel on its idle text.
  }, [isSpinning, durationMs, reelItems.length, prefersReducedMotion]);

  // Timers end with the component only
  useEffect(() => () => {
    if (spinTimerRef.current) clearTimeout(spinTimerRef.current);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  // Calculate translation percentage: -( (targetIndex / reelItems.length) * 100 )%
  const totalItems = reelItems.length;
  const translationPercent = totalItems > 0
    ? -((targetIndex / totalItems) * 100)
    : 0;

  // Transition style: matching the wheel's smooth acceleration & long deceleration
  const reelStyle: React.CSSProperties = {
    transform: `translateY(${translationPercent}%)`,
    transition: isTransitioning
      ? `transform ${durationMs}ms cubic-bezier(0.12, 0.8, 0.2, 1)`
      : 'none',
    willChange: isTransitioning ? 'transform' : 'auto'
  };

  const isLandedFinal = internalLanded || propHasLanded;

  const isBroadcast = variant === 'broadcast';

  if (vertical) {
    const direction: 'up' | 'down' = rollDirection || (side === 'left' ? 'up' : 'down');
    const sidePool = partitionVerticalReelCandidates(maskedCandidates, cleanWinner, side);
    const cycleItems = buildVerticalReelCycle(sidePool);
    const doubledTrack = cycleItems.length >= 2 ? [...cycleItems, ...cycleItems] : [];
    const rollCycleSec = Math.max(0.4, cycleItems.length * VERTICAL_REEL_SEC_PER_ROW).toFixed(2);
    const shouldRoll = Boolean(isSpinning && !prefersReducedMotion && sidePool.length >= 2 && doubledTrack.length > 0);
    const sideOwnsWinner = Boolean(cleanWinner && sidePool.includes(cleanWinner));
    const readyRows = sidePool.slice(0, 2);

    // Static window when stopped/landed: never repeat numbers or leak them onto the opposite side
    const staticRows: string[] = (() => {
      if (isLandedFinal && cleanWinner && sideOwnsWinner) {
        const neighbors = sidePool.filter((c) => c !== cleanWinner);
        if (sidePool.length >= 5 && neighbors.length >= 4) {
          return [neighbors[0], neighbors[1], cleanWinner, neighbors[2], neighbors[3]];
        }
        const mid = Math.floor(sidePool.length / 2);
        return [...neighbors.slice(0, mid), cleanWinner, ...neighbors.slice(mid)].slice(0, 5);
      }
      return sidePool.slice(0, 5);
    })();
    const staticCenterIdx = Math.floor(staticRows.length / 2);

    return (
      <div
        role="region"
        aria-label={`Loan Number Slot Machine Display (${side})`}
        aria-live="polite"
        data-testid={side === 'left' ? 'loan-number-vertical-rail-left' : 'loan-number-vertical-rail'}
        data-reel-side={side}
        data-reel-direction={direction}
        data-reel-rolling={shouldRoll ? 'true' : 'false'}
        className={`w-[90px] sm:w-[176px] md:w-[200px] xl:w-[228px] select-none ${className}`}
      >
        <div className="relative rounded-2xl p-1.5 sm:p-3 bg-gradient-to-b from-[#101a2f] via-[#0b1222] to-[#070b16] border border-[#D4AF37]/55 shadow-[0_14px_34px_rgba(0,0,0,0.88),0_0_24px_rgba(212,175,55,0.16)] flex flex-col items-stretch">
          {/* Header: Loan Account label + status pill */}
          <div className="flex items-center justify-between gap-1 px-0.5 sm:px-1 mb-1.5 sm:mb-2">
            <div className="flex items-center gap-1 min-w-0">
              <span
                className={`w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full shrink-0 ${
                  isSpinning ? 'bg-amber-400 animate-ping' : isLandedFinal ? 'bg-emerald-400' : 'bg-[#D4AF37]'
                }`}
              />
              <span className="text-[8px] sm:text-[10px] xl:text-xs font-black tracking-[0.06em] sm:tracking-[0.14em] uppercase text-[#F5D77F] truncate">
                <span className="sm:hidden">LOAN</span>
                <span className="hidden sm:inline">LOAN REEL</span>
              </span>
            </div>
            <span
              className={`shrink-0 px-1 sm:px-1.5 py-0.5 rounded-full text-[7px] sm:text-[9px] xl:text-[10px] font-extrabold tracking-wider uppercase border ${
                isSpinning
                  ? 'bg-amber-950/70 border-amber-400/50 text-amber-300 animate-pulse'
                  : isLandedFinal
                    ? 'bg-emerald-950/70 border-emerald-400/50 text-emerald-300'
                    : 'bg-black/50 border-[#D4AF37]/35 text-[#F5D77F]/85'
              }`}
            >
              {isSpinning ? 'LIVE' : isLandedFinal ? 'LOCKED' : 'READY'}
            </span>
          </div>

          {/* 5-Row Tall Vertical Reel Chamber (row index 2 is exact vertical lock center) */}
          <div className="relative p-1 rounded-xl bg-[#04060c] border border-[#D4AF37]/35 shadow-inner">
            <div
              id={side === 'left' ? 'loan-number-slot-window-left' : 'loan-number-slot-window'}
              data-testid={side === 'left' ? 'loan-number-slot-window-left' : 'loan-number-slot-window'}
              className="relative w-full overflow-hidden rounded-lg bg-gradient-to-b from-[#03050a] via-[#091020] to-[#03050a] border border-[#D4AF37]/35 shadow-[inset_0_8px_18px_rgba(0,0,0,0.95),inset_0_-8px_18px_rgba(0,0,0,0.95)]"
              style={{ height: 'calc(var(--dl-vslot-row, 42px) * 5)' }}
            >
              {/* Active Center Lock Frame */}
              <div
                className={`absolute inset-x-0 z-10 pointer-events-none border-y transition-colors duration-300 ${
                  isLandedFinal && sideOwnsWinner
                    ? 'border-emerald-400/75 bg-emerald-400/[0.09] shadow-[0_0_16px_rgba(52,211,153,0.2)]'
                    : 'border-[#D4AF37]/65 bg-[#D4AF37]/[0.08] shadow-[0_0_14px_rgba(212,175,55,0.16)]'
                }`}
                style={{ top: 'calc(var(--dl-vslot-row, 42px) * 2)', height: 'var(--dl-vslot-row, 42px)' }}
              >
                <span className="hidden sm:block absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px] text-[#F5D77F] drop-shadow-[0_0_6px_#D4AF37]">
                  ▶
                </span>
                <span className="hidden sm:block absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-[#F5D77F] drop-shadow-[0_0_6px_#D4AF37]">
                  ◀
                </span>
              </div>

              {/* Top & Bottom Cylindrical Rim Vignettes */}
              <div className="absolute top-0 inset-x-0 h-[30%] bg-gradient-to-b from-[#04060c]/95 via-[#04060c]/55 to-transparent pointer-events-none z-20" />
              <div className="absolute bottom-0 inset-x-0 h-[30%] bg-gradient-to-t from-[#04060c]/95 via-[#04060c]/55 to-transparent pointer-events-none z-20" />

              {shouldRoll ? (
                <div
                  id={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                  data-testid={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                  className={`flex flex-col w-full ${direction === 'up' ? 'dl-reel-rolling-up' : 'dl-reel-rolling-down'}`}
                  style={{ animationDuration: `${rollCycleSec}s` }}
                >
                  {doubledTrack.map((loanNum, idx) => (
                    <div
                      key={`v-roll-${side}-${idx}-${loanNum ?? 'empty'}`}
                      style={{ height: 'var(--dl-vslot-row, 42px)' }}
                      aria-hidden={loanNum === null ? 'true' : undefined}
                      className="flex items-center justify-center shrink-0 px-1 sm:px-3 text-center"
                    >
                      {loanNum !== null && (
                        <span className="font-mono whitespace-nowrap font-bold text-[#F5D77F] drop-shadow-[0_0_8px_rgba(245,215,127,0.45)] text-[9.5px] sm:text-[15px] md:text-[17px] xl:text-[19px] tracking-[0.02em] sm:tracking-[0.09em]">
                          {loanNum}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ) : isLandedFinal ? (
                staticRows.length > 0 ? (
                  <div
                    id={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                    data-testid={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                    className="flex flex-col justify-center h-full w-full"
                  >
                    {staticRows.map((loanNum, idx) => {
                      const isWinnerRow = sideOwnsWinner && loanNum === cleanWinner && idx === staticCenterIdx;
                      return (
                        <div
                          key={`v-landed-${side}-${idx}-${loanNum}`}
                          style={{ height: 'var(--dl-vslot-row, 42px)' }}
                          className="flex items-center justify-center shrink-0 px-1 sm:px-3 text-center"
                        >
                          <span
                            className={`font-mono whitespace-nowrap transition-colors duration-300 text-[9.5px] sm:text-[15px] md:text-[17px] xl:text-[19px] tracking-[0.02em] sm:tracking-[0.09em] ${
                              isWinnerRow
                                ? 'font-black text-[#FFFDD0] drop-shadow-[0_0_12px_rgba(245,215,127,0.95)]'
                                : 'font-extrabold text-[#E2E8F0]'
                            }`}
                          >
                            {loanNum}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="h-full flex items-center justify-center px-2 text-center">
                    <span className="font-mono text-[10px] sm:text-xs font-semibold tracking-wider text-gray-400">
                      STANDBY
                    </span>
                  </div>
                )
              ) : (
                /* Ready / Standby state: identical to original cabinet with disjoint candidates per side */
                <div
                  className="relative w-full"
                  style={{ top: 'calc(var(--dl-vslot-row, 42px) * 2)' }}
                >
                  <div
                    id={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                    data-testid={side === 'left' ? 'loan-number-reel-strip-left' : 'loan-number-reel-strip'}
                    className="flex flex-col w-full"
                  >
                    <div
                      style={{ height: 'var(--dl-vslot-row, 42px)' }}
                      className="flex items-center justify-center shrink-0 px-1 sm:px-3 text-center"
                    >
                      <span className="font-sans font-extrabold tracking-[0.1em] sm:tracking-[0.14em] text-[9px] sm:text-xs uppercase text-[#F5D77F]/90">
                        STANDBY
                      </span>
                    </div>
                    {readyRows.map((loanNum, idx) => (
                      <div
                        key={`v-ready-${side}-${idx}-${loanNum}`}
                        style={{ height: 'var(--dl-vslot-row, 42px)' }}
                        className="flex items-center justify-center shrink-0 px-1 sm:px-3 text-center"
                      >
                        <span className="font-mono whitespace-nowrap transition-colors duration-300 text-[9.5px] sm:text-[15px] md:text-[17px] xl:text-[19px] tracking-[0.02em] sm:tracking-[0.09em] font-extrabold text-[#E2E8F0]">
                          {loanNum}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Compact Footer Verification Strip */}
          <div className="mt-1.5 sm:mt-2 px-1 flex items-center justify-center text-center min-h-[18px]">
            {isSpinning ? (
              <span className="inline-flex items-center gap-1 text-[8px] sm:text-[10px] font-bold tracking-wider uppercase text-amber-300">
                <RotateCw className="w-2.5 h-2.5 animate-spin text-amber-400 shrink-0" />
                <span className="truncate">Syncing...</span>
              </span>
            ) : isLandedFinal && cleanWinner && sideOwnsWinner ? (
              <span className="inline-flex items-center gap-1 text-[8px] sm:text-[10px] font-bold tracking-wide text-emerald-300 max-w-full">
                <CheckCircle2 className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-emerald-400 shrink-0" />
                <span className="truncate">{winnerCustomerName || 'Verified'}</span>
              </span>
            ) : (
              <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider uppercase text-[#F5D77F]/65 truncate">
                Official Reel
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (strip) {
    return (
      <div
        role="region"
        aria-label="Loan Number Slot Machine Display"
        data-testid="loan-number-strip"
        className={`w-full select-none ${className}`}
      >
        <div
          id="loan-number-slot-window"
          data-testid="loan-number-slot-window"
          className="relative w-full h-11 overflow-hidden rounded-full border border-[#D4AF37]/45 bg-gradient-to-b from-[#04060c] via-[#0b1222] to-[#04060c] shadow-[inset_0_4px_10px_rgba(0,0,0,0.9),inset_0_-4px_10px_rgba(0,0,0,0.9),0_8px_22px_rgba(0,0,0,0.5)]"
        >
          <div className="absolute top-0 inset-x-0 h-2.5 bg-gradient-to-b from-black/90 to-transparent pointer-events-none z-20" />
          <div className="absolute bottom-0 inset-x-0 h-2.5 bg-gradient-to-t from-black/90 to-transparent pointer-events-none z-20" />
          {!isEmpty && (
            <div id="loan-number-reel-strip" data-testid="loan-number-reel-strip" style={reelStyle} className="flex flex-col w-full">
              {reelItems.map((loanNum, idx) => {
                const isHighlighted = isLandedFinal && idx === reelItems.length - 1;
                return (
                  <div key={`reel-item-${idx}-${loanNum}`} className="h-11 flex items-center justify-center shrink-0 px-5 text-center">
                    <span
                      className={`truncate max-w-full font-mono font-black tracking-widest ${isHighlighted ? 'text-[#FFFDD0] drop-shadow-[0_0_12px_rgba(245,215,127,0.9)]' : 'text-[#F5D77F]'
                        }`}
                      style={{ fontSize: 20 }}
                    >
                      {idx === 0 ? '' : loanNum}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Loan Number Slot Machine Display"
      aria-live="polite"
      className={`w-full select-none ${className}`}
    >
      {/* Outer Slot Cabinet Frame */}
      <div
        className={
          isBroadcast
            ? 'relative rounded-2xl p-2.5 sm:p-3 bg-gradient-to-b from-[#101a2f] via-[#0b1222] to-[#070b16] border border-[#D4AF37]/50 shadow-[0_8px_24px_rgba(0,0,0,0.85),0_0_15px_rgba(212,175,55,0.12)]'
            : 'relative rounded-2xl sm:rounded-3xl p-3 sm:p-4 bg-gradient-to-b from-[#0B1F3A] via-[#0E2849] to-[#061224] border-2 sm:border-[3px] border-[#C79A3B] shadow-[0_12px_36px_rgba(4,9,20,0.7),0_0_24px_rgba(199,154,59,0.3),inset_0_1px_1px_rgba(255,255,255,0.2)]'
        }
      >
        {/* Four Corner Rivets / Golden Studs (only in default mode) */}
        {!isBroadcast && (
          <>
            <div className="absolute top-2 left-2 w-2.5 h-2.5 rounded-full bg-gradient-to-br from-[#FFE082] via-[#C79A3B] to-[#785412] border border-[#5A3E0B] shadow-sm pointer-events-none" />
            <div className="absolute top-2 right-2 w-2.5 h-2.5 rounded-full bg-gradient-to-br from-[#FFE082] via-[#C79A3B] to-[#785412] border border-[#5A3E0B] shadow-sm pointer-events-none" />
            <div className="absolute bottom-2 left-2 w-2.5 h-2.5 rounded-full bg-gradient-to-br from-[#FFE082] via-[#C79A3B] to-[#785412] border border-[#5A3E0B] shadow-sm pointer-events-none" />
            <div className="absolute bottom-2 right-2 w-2.5 h-2.5 rounded-full bg-gradient-to-br from-[#FFE082] via-[#C79A3B] to-[#785412] border border-[#5A3E0B] shadow-sm pointer-events-none" />
          </>
        )}

        {/* Cabinet Marquee / Header Badge */}
        <div className="flex items-center justify-between px-2 sm:px-3 mb-1.5 sm:mb-2">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${isSpinning ? 'bg-amber-400 animate-ping' : isLandedFinal ? 'bg-emerald-400' : 'bg-[#D4AF37]'
                }`}
            />
            <span className="text-[10px] sm:text-xs xl:text-sm font-black tracking-[0.2em] xl:tracking-[0.12em] whitespace-nowrap uppercase text-[#F5D77F]/90">
              {isSpinning
                ? ''
                : isLandedFinal
                  ? 'OFFICIAL WINNING LOAN ACCOUNT'
                  : 'OFFICIAL LOAN NUMBER REVEAL'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {isSpinning ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-950/60 border border-amber-400/40 text-[9px] sm:text-[10px] xl:text-[13px] font-bold text-amber-300 tracking-wider animate-pulse">
                <RotateCw className="w-2.5 h-2.5 animate-spin text-amber-400" />
                <span>SYNCED</span>
              </span>
            ) : isLandedFinal ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-400/40 text-[9px] sm:text-[10px] xl:text-[13px] font-bold text-emerald-300 tracking-wider">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400" />
                <span>VERIFIED</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/40 border border-[#D4AF37]/30 text-[9px] sm:text-[10px] xl:text-[13px] font-bold text-[#F5D77F]/80 tracking-wider">
                <Sparkles className="w-2.5 h-2.5 text-[#D4AF37]" />
                <span>STANDBY</span>
              </span>
            )}
          </div>
        </div>

        {/* Central Display Bezel / Chamber */}
        <div
          className={`relative p-1 rounded-xl ${isBroadcast
            ? 'bg-[#04060c] border border-[#D4AF37]/30 shadow-inner'
            : 'p-1.5 sm:p-2 bg-gradient-to-b from-[#181C24] via-[#0E121A] to-[#202530] border-2 border-[#C79A3B]/70 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)]'
            }`}
        >
          {/* THE DISPLAY WINDOW: Exactly ONE horizontal row and ONE visible column */}
          <div
            id="loan-number-slot-window"
            data-testid="loan-number-slot-window"
            className="relative w-full h-12 sm:h-14 overflow-hidden rounded-lg bg-gradient-to-b from-[#04060c] via-[#070b16] to-[#04060c] border border-[#D4AF37]/40 shadow-[inset_0_6px_14px_rgba(0,0,0,0.95),inset_0_-6px_14px_rgba(0,0,0,0.95)]"
          >
            {/* Left & Right Alignment Indicators */}
            <div className="absolute left-2 sm:left-3 top-1/2 -translate-y-1/2 z-20 pointer-events-none text-[#F5D77F] text-xs sm:text-sm drop-shadow-[0_0_6px_#D4AF37]">
              ▶
            </div>
            <div className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 z-20 pointer-events-none text-[#F5D77F] text-xs sm:text-sm drop-shadow-[0_0_6px_#D4AF37]">
              ◀
            </div>

            {/* Horizontal Center Hairline Alignment Guide */}
            <div className="absolute inset-x-8 top-1/2 -translate-y-1/2 h-[1px] bg-gradient-to-r from-transparent via-[#D4AF37]/30 to-transparent pointer-events-none z-10" />

            {/* Cylindrical Drum 3D Shadows (top and bottom curved reel illusion) */}
            <div className="absolute top-0 inset-x-0 h-3 sm:h-4 bg-gradient-to-b from-black/90 via-black/40 to-transparent pointer-events-none z-20" />
            <div className="absolute bottom-0 inset-x-0 h-3 sm:h-4 bg-gradient-to-t from-black/90 via-black/40 to-transparent pointer-events-none z-20" />

            {/* Glass Glare Sheen Reflection */}
            <div className="absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-transparent pointer-events-none z-20" />

            {/* The Animated Vertical Reel Drum */}
            {!isEmpty ? (
              <div
                id="loan-number-reel-strip"
                data-testid="loan-number-reel-strip"
                style={reelStyle}
                className="flex flex-col w-full"
              >
                {reelItems.map((loanNum, idx) => {
                  const isWinningStop = idx === reelItems.length - 1;
                  const isHighlighted = isLandedFinal && isWinningStop;
                  const isIdleSlot = idx === 0 && !isSpinning && !isLandedFinal;

                  return (
                    <div
                      key={`reel-item-${idx}-${loanNum}`}
                      className="h-12 sm:h-14 flex items-center justify-center shrink-0 px-4 sm:px-8 text-center"
                    >
                      {isIdleSlot ? (
                        <FitIdleText
                          text={loanNum}
                          className="font-sans font-black tracking-widest text-xs sm:text-sm xl:text-base uppercase text-[#F5D77F] drop-shadow-[0_0_8px_rgba(245,215,127,0.4)]"
                        />
                      ) : (
                        <span
                          className={`transition-colors duration-300 truncate max-w-full ${isIdleSlot
                            ? 'font-sans font-black tracking-widest text-xs sm:text-sm xl:text-base uppercase text-[#F5D77F] drop-shadow-[0_0_8px_rgba(245,215,127,0.4)]'
                            : isHighlighted
                              ? 'font-mono font-black tracking-widest text-lg sm:text-2xl md:text-3xl text-[#FFFDD0] drop-shadow-[0_0_14px_rgba(245,215,127,0.9)] scale-105'
                              : isSpinning
                                ? 'font-mono font-bold tracking-widest text-lg sm:text-2xl md:text-3xl text-[#F5D77F] drop-shadow-[0_0_8px_rgba(245,215,127,0.5)]'
                                : 'font-mono font-black tracking-widest text-lg sm:text-2xl md:text-3xl text-[#E2E8F0] drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]'
                            }`}
                        >
                          {loanNum}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Truthful Empty / No-Winner State */
              <div className="h-full flex items-center justify-center px-4">
                <span className="font-mono text-xs sm:text-sm xl:text-lg font-semibold tracking-wider text-gray-400 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-500/80" />
                  <span>{emptyMessage}</span>
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Footer Verification Badge (only in default mode) */}
        {!isBroadcast && (
          <div className="mt-2.5 sm:mt-3 flex flex-col sm:flex-row items-center justify-between gap-1.5 px-2 text-[11px] sm:text-xs xl:text-base">
            <div className="flex items-center gap-1.5 text-gray-300">
              <ShieldCheck className="w-3.5 h-3.5 text-[#C79A3B]" />
              <span className="font-medium text-gray-400">Dhanlakshmi Mahaevents System</span>
            </div>

            <div>
              {isSpinning ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-950/60 border border-amber-400/50 text-amber-300 font-bold tracking-wide animate-pulse">
                  <RotateCw className="w-3 h-3 animate-spin text-amber-400" />
                  <span>Synchronized with Live Wheel</span>
                </span>
              ) : isLandedFinal && cleanWinner ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-950/70 border border-emerald-400/60 text-emerald-300 font-bold tracking-wide shadow-sm">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Verified Winner Loan Account{winnerCustomerName ? ` (${winnerCustomerName})` : ''}</span>
                </span>
              ) : isEmpty ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gray-900/60 border border-gray-600/40 text-gray-400 font-medium">
                  <span>Standby • No Winner Selected</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#0B1F3A]/80 border border-blue-400/40 text-blue-200 font-semibold tracking-wide">
                  <span>Ready for Draw • Standby</span>
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
