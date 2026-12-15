import { useEffect, type RefObject } from 'react';

export interface AutoScrollTiming {
  maxScroll: number;
  downDurationMs: number;
  holdDurationMs: number;
  returnDurationMs: number;
}

export interface AutoScrollOptions {
  enabled: boolean;
  /** Distinct key per winner announcement (e.g. batchId + winner count) to reset and re-measure on new draws. */
  contentKey: string;
  startDelayMs?: number;
  holdDurationMs?: number;
  minDownDurationMs?: number;
  pxPerSec?: number;
  /** Pause active auto-scroll while pointer hovers over the container and resume on leave (default true). */
  pauseOnHover?: boolean;
}

const DEFAULT_START_DELAY_MS = 1200;
const DEFAULT_HOLD_DURATION_MS = 2000;
const DEFAULT_MIN_DOWN_MS = 6000;
const DEFAULT_PX_PER_SEC = 135;
const OVERFLOW_EPSILON_PX = 2;

export function computeAutoScrollTiming(
  scrollableDistance: number,
  opts?: {
    holdDurationMs?: number;
    minDownDurationMs?: number;
    pxPerSec?: number;
  }
): AutoScrollTiming | null {
  if (!Number.isFinite(scrollableDistance) || scrollableDistance <= OVERFLOW_EPSILON_PX) {
    return null;
  }
  const pxPerSec = opts?.pxPerSec && opts.pxPerSec > 0 ? opts.pxPerSec : DEFAULT_PX_PER_SEC;
  const minDownDurationMs =
    opts?.minDownDurationMs !== undefined && opts.minDownDurationMs >= 0
      ? opts.minDownDurationMs
      : DEFAULT_MIN_DOWN_MS;
  const holdDurationMs =
    opts?.holdDurationMs !== undefined && opts.holdDurationMs >= 0
      ? opts.holdDurationMs
      : DEFAULT_HOLD_DURATION_MS;

  const downDurationMs = Math.max(minDownDurationMs, Math.round((scrollableDistance / pxPerSec) * 1000));
  const returnDurationMs = Math.min(3000, Math.max(1200, Math.round(downDurationMs * 0.25)));

  return {
    maxScroll: scrollableDistance,
    downDurationMs,
    holdDurationMs,
    returnDurationMs,
  };
}

/**
 * Smooth trapezoidal-velocity curve: brief ramp up (2%), steady reading cruise (96%), smooth settle (2%).
 */
export function easeAutoScrollProgress(rawT: number): number {
  const t = Math.max(0, Math.min(1, rawT));
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const r = 0.02;
  const v = 1 / (1 - r);
  if (t < r) {
    return 0.5 * v * ((t * t) / r);
  }
  if (t <= 1 - r) {
    return 0.5 * v * r + v * (t - r);
  }
  const rem = 1 - t;
  return 1 - 0.5 * v * ((rem * rem) / r);
}

export function easeInOutCubic(rawT: number): number {
  const t = Math.max(0, Math.min(1, rawT));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const SCROLL_INTERRUPT_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

/**
 * Automatically scrolls an overflowing Winners Announced container from top to bottom once per
 * announcement: pauses at top, scrolls smoothly down, pauses at bottom, and smoothly returns to
 * the top. Pauses while the pointer hovers over the container and stops immediately on manual
 * scroll/interaction or button click; respects `prefers-reduced-motion`.
 */
export function useAutoScrollAnnouncement(
  containerRef: RefObject<HTMLElement | null>,
  options: AutoScrollOptions
): void {
  const {
    enabled,
    contentKey,
    startDelayMs = DEFAULT_START_DELAY_MS,
    holdDurationMs = DEFAULT_HOLD_DURATION_MS,
    minDownDurationMs = DEFAULT_MIN_DOWN_MS,
    pxPerSec = DEFAULT_PX_PER_SEC,
    pauseOnHover = true,
  } = options;

  useEffect(() => {
    if (!enabled || !contentKey) return;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const rawEl = containerRef.current;
    if (!rawEl) return;
    const el: HTMLElement = rawEl;

    const motionQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (motionQuery?.matches) return;

    let cancelled = false;
    let startedCycle = false;
    let completedCycle = false;
    let hoverPaused = false;
    if (pauseOnHover) {
      try {
        if (el.matches(':hover')) hoverPaused = true;
      } catch {
        // Ignore :hover check failures in non-browser DOM shims
      }
    }
    let settleRafId: number | null = null;
    let rafId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let lastProgrammaticTop = el.scrollTop;
    let lastProgrammaticTarget = el.scrollTop;

    const applyScrollTop = (nextTop: number) => {
      lastProgrammaticTarget = nextTop;
      el.scrollTop = nextTop;
      lastProgrammaticTop = el.scrollTop;
    };

    // Always begin a fresh announcement at the top before measuring overflow.
    if (el.scrollTop !== 0) {
      applyScrollTop(0);
    }

    const cancelTimersAndRaf = () => {
      if (settleRafId !== null) {
        window.cancelAnimationFrame(settleRafId);
        settleRafId = null;
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const cleanupListeners = () => {
      el.removeEventListener('mouseenter', onMouseEnter);
      el.removeEventListener('mouseleave', onMouseLeave);
      el.removeEventListener('wheel', onManualInteract);
      el.removeEventListener('touchstart', onManualInteract);
      el.removeEventListener('touchmove', onManualInteract);
      el.removeEventListener('pointerdown', onManualInteract);
      el.removeEventListener('scroll', onElementScroll);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('resize', onViewportResize);
      document.removeEventListener('pointerdown', onDocumentControlInteract, true);
      document.removeEventListener('click', onDocumentControlInteract, true);
      if (motionQuery) {
        motionQuery.removeEventListener('change', onMotionPreferenceChange);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
    };

    const stopAll = () => {
      if (cancelled) return;
      cancelled = true;
      cancelTimersAndRaf();
      cleanupListeners();
    };

    function onMouseEnter() {
      if (!pauseOnHover || cancelled || completedCycle) return;
      hoverPaused = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function onMouseLeave() {
      if (!pauseOnHover || cancelled || completedCycle) return;
      if (!hoverPaused) return;
      hoverPaused = false;
      if (startedCycle && rafId === null) {
        lastFrameTime = performance.now();
        rafId = window.requestAnimationFrame(step);
      }
    }

    function onManualInteract() {
      stopAll();
    }

    function onElementScroll() {
      if (cancelled) return;
      // Ignore scroll events triggered by our own rAF scrollTop writes (allowing sub-pixel / DPR rounding tolerance).
      const diff = Math.min(
        Math.abs(el.scrollTop - lastProgrammaticTop),
        Math.abs(el.scrollTop - lastProgrammaticTarget)
      );
      if (diff > 12) {
        stopAll();
      }
    }

    function onWindowKeyDown(e: KeyboardEvent) {
      if (SCROLL_INTERRUPT_KEYS.has(e.key)) {
        stopAll();
      }
    }

    function onDocumentControlInteract(e: Event) {
      const target = e.target;
      if (target instanceof Element && target.closest('button, a, [role="button"], input, select, [data-stop-autoscroll]')) {
        stopAll();
      }
    }

    function onMotionPreferenceChange(e: MediaQueryListEvent) {
      if (e.matches) {
        stopAll();
      }
    }

    let phase: 'topPause' | 'down' | 'hold' | 'up' = 'topPause';
    let phaseElapsedMs = 0;
    let lastFrameTime = 0;
    const activeTopPauseMs = Math.max(0, startDelayMs);
    let baseMaxScroll = 0;
    let activeDownMs = 0;
    let activeHoldMs = Math.max(0, holdDurationMs);
    let activeReturnMs = 0;
    let returnStartTop = 0;

    const getScrollableDistance = () => Math.max(0, el.scrollHeight - el.clientHeight);

    const step = (now: number) => {
      if (cancelled) return;
      if (hoverPaused) {
        rafId = null;
        return;
      }

      const dt = Math.min(100, Math.max(0, now - lastFrameTime));
      lastFrameTime = now;
      phaseElapsedMs += dt;

      const liveMaxScroll = getScrollableDistance();

      if (phase === 'topPause') {
        if (liveMaxScroll <= OVERFLOW_EPSILON_PX) {
          stopAll();
          return;
        }
        if (phaseElapsedMs >= activeTopPauseMs) {
          const refreshedTiming = computeAutoScrollTiming(liveMaxScroll, {
            holdDurationMs,
            minDownDurationMs,
            pxPerSec,
          });
          if (!refreshedTiming) {
            stopAll();
            return;
          }
          baseMaxScroll = liveMaxScroll;
          activeDownMs = refreshedTiming.downDurationMs;
          activeHoldMs = refreshedTiming.holdDurationMs;
          activeReturnMs = refreshedTiming.returnDurationMs;
          phase = 'down';
          phaseElapsedMs = 0;
        } else {
          rafId = window.requestAnimationFrame(step);
          return;
        }
      }

      if (phase === 'down') {
        if (liveMaxScroll <= OVERFLOW_EPSILON_PX) {
          stopAll();
          return;
        }

        // Recalculate timing cleanly if content/viewport size shifted notably during scroll
        if (Math.abs(liveMaxScroll - baseMaxScroll) > 32) {
          const updated = computeAutoScrollTiming(liveMaxScroll, {
            holdDurationMs,
            minDownDurationMs,
            pxPerSec,
          });
          if (!updated) {
            stopAll();
            return;
          }
          const prevFrac = activeDownMs > 0 ? Math.min(1, Math.max(0, phaseElapsedMs / activeDownMs)) : 0;
          activeDownMs = updated.downDurationMs;
          activeHoldMs = updated.holdDurationMs;
          activeReturnMs = updated.returnDurationMs;
          baseMaxScroll = liveMaxScroll;
          phaseElapsedMs = prevFrac * activeDownMs;
        }

        const progress = activeDownMs > 0 ? Math.min(1, phaseElapsedMs / activeDownMs) : 1;
        const targetTop = liveMaxScroll * easeAutoScrollProgress(progress);
        applyScrollTop(targetTop);

        if (progress >= 1) {
          applyScrollTop(liveMaxScroll);
          phase = 'hold';
          phaseElapsedMs = 0;
        }
        rafId = window.requestAnimationFrame(step);
        return;
      }

      if (phase === 'hold') {
        if (phaseElapsedMs >= activeHoldMs) {
          phase = 'up';
          phaseElapsedMs = 0;
          returnStartTop = el.scrollTop;
        }
        rafId = window.requestAnimationFrame(step);
        return;
      }

      // phase === 'up'
      const progress = activeReturnMs > 0 ? Math.min(1, phaseElapsedMs / activeReturnMs) : 1;
      const targetTop = returnStartTop * (1 - easeInOutCubic(progress));
      applyScrollTop(targetTop);

      if (progress >= 1) {
        applyScrollTop(0);
        completedCycle = true;
        stopAll();
        return;
      }

      rafId = window.requestAnimationFrame(step);
    };

    const tryStartCycle = () => {
      if (cancelled || startedCycle || completedCycle) return;
      const distance = getScrollableDistance();
      const timing = computeAutoScrollTiming(distance, {
        holdDurationMs,
        minDownDurationMs,
        pxPerSec,
      });
      if (!timing) return;

      startedCycle = true;
      baseMaxScroll = distance;
      activeDownMs = timing.downDurationMs;
      activeHoldMs = timing.holdDurationMs;
      activeReturnMs = timing.returnDurationMs;
      phase = activeTopPauseMs > 0 ? 'topPause' : 'down';
      phaseElapsedMs = 0;
      lastFrameTime = performance.now();
      if (!hoverPaused) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    function onViewportResize() {
      if (!cancelled && !startedCycle && !completedCycle && settleRafId === null) {
        tryStartCycle();
      }
    }

    el.addEventListener('mouseenter', onMouseEnter, { passive: true });
    el.addEventListener('mouseleave', onMouseLeave, { passive: true });
    el.addEventListener('wheel', onManualInteract, { passive: true });
    el.addEventListener('touchstart', onManualInteract, { passive: true });
    el.addEventListener('touchmove', onManualInteract, { passive: true });
    el.addEventListener('pointerdown', onManualInteract, { passive: true });
    el.addEventListener('scroll', onElementScroll, { passive: true });
    window.addEventListener('keydown', onWindowKeyDown, { passive: true });
    window.addEventListener('resize', onViewportResize, { passive: true });
    document.addEventListener('pointerdown', onDocumentControlInteract, true);
    document.addEventListener('click', onDocumentControlInteract, true);
    if (motionQuery) {
      motionQuery.addEventListener('change', onMotionPreferenceChange);
    }

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        if (!cancelled && !startedCycle && !completedCycle && settleRafId === null) {
          tryStartCycle();
        }
      });
      resizeObserver.observe(el);
      if (el.firstElementChild instanceof HTMLElement) {
        resizeObserver.observe(el.firstElementChild);
      }
    }

    // Wait for post-paint layout before measuring card heights and launching top pause + scroll cycle.
    settleRafId = window.requestAnimationFrame(() => {
      settleRafId = window.requestAnimationFrame(() => {
        settleRafId = null;
        tryStartCycle();
      });
    });

    return () => {
      cancelled = true;
      cancelTimersAndRaf();
      cleanupListeners();
    };
  }, [enabled, contentKey, startDelayMs, holdDurationMs, minDownDurationMs, pxPerSec, pauseOnHover, containerRef]);
}
