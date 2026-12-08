import React, { useEffect, useRef } from 'react';

/** The page-wide gesture listener: unlocks, except for clicks on the sound icon (it has its own handler). */
export function unlockListener(unlock: () => void) {
  return (e: Event) => {
    const target = e.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest('[data-sound-toggle]')) return;
    unlock();
  };
}

/**
 * Draw screens (operator, live screen, synced devices): when the browser blocks autoplay, the next
 * click / tap / key press anywhere on the page unlocks audio silently. There is no extra button:
 * the existing sound icon only shows a small pulsing dot (<SoundBlockedDot />) while audio is blocked.
 *
 * `unlock` is called once per user gesture while `blocked` is true. Clicks on the sound icon itself
 * (marked with data-sound-toggle) are left to that icon's own handler, so one click never both
 * unlocks and toggles mute.
 */
export function useAudioUnlock(blocked: boolean, unlock: () => void) {
  const unlockRef = useRef(unlock);
  unlockRef.current = unlock;
  useEffect(() => {
    if (!blocked) return;
    const onGesture = unlockListener(() => unlockRef.current());
    const opts = { capture: true } as const;
    document.addEventListener('pointerdown', onGesture, opts);
    document.addEventListener('keydown', onGesture, opts);
    document.addEventListener('touchstart', onGesture, opts);
    return () => {
      document.removeEventListener('pointerdown', onGesture, opts);
      document.removeEventListener('keydown', onGesture, opts);
      document.removeEventListener('touchstart', onGesture, opts);
    };
  }, [blocked]);
}

/**
 * Plays an audio element muted for an instant, which the browser counts as the user's permission
 * for later plays, then restores it. Nothing is heard.
 */
export function primeAudio(audio: HTMLAudioElement | null | undefined) {
  if (!audio) return;
  const wasMuted = audio.muted;
  audio.muted = true;
  const p = audio.play();
  const restore = () => {
    audio.pause();
    audio.currentTime = 0;
    audio.muted = wasMuted;
  };
  if (p && typeof p.then === 'function') p.then(restore).catch(() => { audio.muted = wasMuted; });
  else restore();
}

/** The subtle "sound is blocked" marker on the existing sound icon (the icon needs `relative`). */
export function SoundBlockedDot() {
  return (
    <span
      aria-hidden="true"
      data-testid="sound-blocked-dot"
      className="pointer-events-none absolute top-1 right-1 flex h-2 w-2"
    >
      <span className="absolute inline-flex h-full w-full rounded-full bg-amber-300 opacity-60 motion-safe:animate-ping" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-300" />
    </span>
  );
}
