import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Sizes the draw wheel from the space it actually has (layout only).
 *
 * The stage element is the box the wheel screen must fit in (no scrolling); the content element is
 * everything inside it (title, wheel, countdown, loan-number strip). The wheel box carries
 * `data-wheel-box` (SpinWheel sets it). Everything that is not the wheel keeps its own height, so
 *   wheel = stage height - (content height - wheel height)
 * fits in one step; it is also kept within the width.
 *
 * There is ONE layout for every draw: the wheel centred with the countdown (and the loan-number strip)
 * directly under it. Nothing here switches layouts.
 */
export interface WheelFitOptions {
  /** Re-attach when the wheel screen mounts (the stage element may not exist at first). */
  active?: boolean;
  /** Extra width the wheel needs beyond its box (outer ring + glow), per side. */
  ringPx?: number;
  min?: number;
  max?: number;
  /** Initial size before the first measurement. */
  initial?: number;
}

export function useWheelFit(
  stageRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  { active = true, ringPx = 24, min = 140, max = 900, initial = 420 }: WheelFitOptions = {},
): { size: number } {
  const [size, setSize] = useState(initial);
  const sizeRef = useRef(size);
  sizeRef.current = size;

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

      const wheelH = wheelBox.offsetHeight;
      const overheadV = content.offsetHeight - wheelH;
      const target = Math.round(Math.max(min, Math.min(max, H - overheadV, W - ringPx * 2)));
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
  }, [stageRef, contentRef, active, ringPx, min, max]);

  return { size };
}
