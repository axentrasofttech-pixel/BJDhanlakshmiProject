import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Sizes the draw wheel from the space it actually has (layout only).
 *
 * The stage element is the box the wheel screen must fit in (no scrolling); the content element is
 * everything inside it (title, wheel row with optional right-side vertical loan slider, countdown).
 * The wheel box carries `data-wheel-box` and the optional right-side vertical rail carries
 * `data-wheel-rail`.
 *
 * When `allowSymmetric` is true and both sides of the centered wheel have enough horizontal space
 * for the right-side rail, `symmetric` is true (1fr | wheel | 1fr), keeping the wheel strictly
 * centered at the stage midpoint with the vertical loan-number slider aligned on its right.
 * Otherwise, `[wheel] + [rail]` pair horizontally side-by-side centered in the available width.
 */
export interface WheelFitOptions {
  /** Re-attach when the wheel screen mounts (the stage element may not exist at first). */
  active?: boolean;
  /** Keep the wheel centered via symmetric 1fr side tracks on wide full-screen stages. */
  allowSymmetric?: boolean;
  /** Whether a right-side vertical rail is present beside the wheel (re-measures when toggled). */
  hasRail?: boolean;
  /** Extra width the wheel needs beyond its box (outer ring + glow), per side. */
  ringPx?: number;
  min?: number;
  max?: number;
  /** Initial size before the first measurement. */
  initial?: number;
  /** Minimum horizontal gap between wheel outer rim and right-side vertical rail on desktop. */
  railGap?: number;
}

export function useWheelFit(
  stageRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  { active = true, allowSymmetric = true, hasRail = false, ringPx = 24, min = 140, max = 900, initial = 420, railGap = 24 }: WheelFitOptions = {},
): { size: number; symmetric: boolean } {
  const [size, setSize] = useState(initial);
  const [symmetric, setSymmetric] = useState(false);
  const sizeRef = useRef(size);
  const symRef = useRef(symmetric);
  sizeRef.current = size;
  symRef.current = symmetric;

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    if (!active || !stage || !content || typeof window === 'undefined') return;
    let frame = 0;

    const measure = () => {
      frame = 0;
      const wheelBox = content.querySelector<HTMLElement>('[data-wheel-box]');
      if (!wheelBox) return;
      const cs = window.getComputedStyle(stage);
      const H = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const W = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (H <= 0 || W <= 0) return;

      const rowEl = wheelBox.closest<HTMLElement>('[data-wheel-row]');
      const railEl = content.querySelector<HTMLElement>('[data-wheel-rail]');
      const leftRailEl = content.querySelector<HTMLElement>('[data-wheel-rail-left]');
      const railW = Math.max(railEl ? railEl.offsetWidth : 0, leftRailEl ? leftRailEl.offsetWidth : 0);
      const effectiveRing = W < 640 ? Math.min(ringPx, 16) : ringPx;
      const gap = railW > 0 ? (W < 640 ? 8 : railGap) : 0;

      const rowTopPad = rowEl ? (parseFloat(window.getComputedStyle(rowEl).paddingTop) || 0) : 0;
      const wheelH = wheelBox.offsetHeight;
      const overheadV = rowEl
        ? (content.offsetHeight - rowEl.offsetHeight) + rowTopPad + 8
        : (content.offsetHeight - wheelH);
      const heightLimit = H - overheadV;

      const pairedWidthLimit = railW > 0
        ? W - 2 * (railW + gap + effectiveRing)
        : W - effectiveRing * 2;
      const symmetricWidthLimit = W - 2 * (railW + gap + effectiveRing);
      const nextSymmetric = Boolean(
        allowSymmetric && railW > 0 && W >= 760 && symmetricWidthLimit >= Math.min(heightLimit, 340)
      );
      const widthLimit = nextSymmetric ? symmetricWidthLimit : pairedWidthLimit;

      const target = Math.round(Math.max(min, Math.min(max, heightLimit, widthLimit)));
      if (nextSymmetric !== symRef.current) setSymmetric(nextSymmetric);
      if (Math.abs(target - sizeRef.current) >= 2) setSize(target);
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(stage);
    ro?.observe(content);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [stageRef, contentRef, active, allowSymmetric, hasRail, ringPx, min, max, railGap, symmetric]);

  return { size, symmetric };
}
