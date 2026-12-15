import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAudioUnlock } from '../../hooks/useAudioUnlock';

/**
 * Featured prize video behind the winner (Thar / Alto / Honda Activa, see src/utils/prizeVideos.ts).
 *
 * Mount it as soon as the spin starts (`active` false): the video loads hidden, so it is ready at the
 * reveal. When `active` turns true it fades in and plays: looped, inline, and muted by default
 * (unless the caller passes `muted={false}`, e.g. for Thar reveal audio). If unmuted playback is
 * blocked by browser autoplay rules, it immediately falls back to muted playback and unlocks audio
 * on the next user gesture so video never stalls. A dark overlay keeps winner details readable on top.
 */
export interface PrizeVideoBackdropProps {
  src: string | null;
  active: boolean;
  /** Default true so non-Thar prize videos stay muted; set false for Thar reveal audio when unmuted. */
  muted?: boolean;
  /** Incremented by the parent when audio is explicitly unlocked/unmuted via user gesture. */
  audioUnlockKey?: number;
  /** Called if unmuted playback rejects due to browser autoplay restriction. */
  onAudioBlocked?: () => void;
  /** Called when unmuted playback succeeds after a user gesture or unmute toggle. */
  onAudioUnlocked?: () => void;
  /** positioning classes of the layer (e.g. "absolute inset-0 -z-10") */
  className?: string;
  /** overlay strength 0..1 (default 0.55); ignored by the hero variant */
  dim?: number;
  /** 'hero': the video is the hero of a single-winner reveal: no dimming, only a soft gradient at the
   *  top and a darker one over the bottom third (where the winner's lower-third sits). */
  variant?: 'dim' | 'hero';
  /** Called once when the file cannot be played (the caller shows its normal winner card). */
  onFailed?: (src: string) => void;
}

/**
 * The prize videos carry a small generator sparkle mark near the bottom-right corner of the frame
 * (centre at 90.6% / 83.3% of the frame). In the hero variant a soft blurred patch covers it; its place
 * follows object-fit: cover for any screen size.
 */
const WATERMARK = { x: 0.906, y: 0.833, r: 0.045 };

function useWatermarkPatch(video: HTMLVideoElement | null, enabled: boolean) {
  const [patch, setPatch] = useState<{ left: number; top: number; size: number } | null>(null);
  useEffect(() => {
    if (!enabled || !video) { setPatch(null); return; }
    const place = () => {
      const vw = video.videoWidth || 1920;
      const vh = video.videoHeight || 1080;
      const cw = video.clientWidth;
      const ch = video.clientHeight;
      if (!cw || !ch) return;
      const scale = Math.max(cw / vw, ch / vh); // object-fit: cover
      const dw = vw * scale;
      const dh = vh * scale;
      const size = Math.max(36, WATERMARK.r * 2 * dw * 0.62);
      setPatch({
        left: (cw - dw) / 2 + WATERMARK.x * dw - size / 2,
        top: (ch - dh) / 2 + WATERMARK.y * dh - size / 2,
        size,
      });
    };
    place();
    video.addEventListener('loadedmetadata', place);
    window.addEventListener('resize', place);
    return () => {
      video.removeEventListener('loadedmetadata', place);
      window.removeEventListener('resize', place);
    };
  }, [video, enabled]);
  return patch;
}

function applyMuteState(v: HTMLVideoElement, shouldMute: boolean) {
  v.defaultMuted = shouldMute;
  v.muted = shouldMute;
  if (!shouldMute) v.volume = 1;
}

export default function PrizeVideoBackdrop({
  src,
  active,
  muted = true,
  audioUnlockKey = 0,
  onAudioBlocked,
  onAudioUnlocked,
  className = 'absolute inset-0',
  dim = 0.55,
  variant = 'dim',
  onFailed,
}: PrizeVideoBackdropProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [videoAudioBlocked, setVideoAudioBlocked] = useState(false);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const patch = useWatermarkPatch(videoEl, variant === 'hero' && !failed && Boolean(src));
  const onAudioBlockedRef = useRef(onAudioBlocked);
  const onAudioUnlockedRef = useRef(onAudioUnlocked);
  onAudioBlockedRef.current = onAudioBlocked;
  onAudioUnlockedRef.current = onAudioUnlocked;

  useEffect(() => {
    setFailed(false);
    setVideoAudioBlocked(false);
  }, [src]);

  const startPlayback = useCallback(
    (v: HTMLVideoElement, allowMutedFallback: boolean) => {
      const wantAudio = active && !muted && !failed;
      applyMuteState(v, !wantAudio);
      const p = v.play();
      if (!p || typeof p.then !== 'function') {
        if (wantAudio) {
          setVideoAudioBlocked(false);
          onAudioUnlockedRef.current?.();
        }
        return;
      }
      p.then(() => {
        if (wantAudio) {
          setVideoAudioBlocked(false);
          onAudioUnlockedRef.current?.();
        }
      }).catch(() => {
        if (wantAudio && allowMutedFallback) {
          applyMuteState(v, true);
          v.play().catch(() => { });
          setVideoAudioBlocked(true);
          onAudioBlockedRef.current?.();
        }
      });
    },
    [active, muted, failed]
  );

  useEffect(() => {
    const v = videoRef.current;
    if (!v || failed) return;
    if (!active) {
      v.pause();
      applyMuteState(v, true);
      setVideoAudioBlocked(false);
      return;
    }
    if (muted) {
      setVideoAudioBlocked(false);
      if (v.paused) startPlayback(v, false);
      else applyMuteState(v, true);
      return;
    }
    startPlayback(v, true);
  }, [active, muted, src, failed, audioUnlockKey, startPlayback]);

  // Synchronous user-gesture retry when browser autoplay blocked unmuted video audio
  useAudioUnlock(videoAudioBlocked && active && !muted && !failed, () => {
    const v = videoRef.current;
    if (v) startPlayback(v, true);
  });

  if (!src || failed) return null;

  const effectiveDomMuted = muted || !active || videoAudioBlocked;

  return (
    <div
      className={`${className} overflow-hidden pointer-events-none`}
      data-testid="prize-video-layer"
      data-active={active ? 'true' : 'false'}
      data-variant={variant}
      data-audio-muted={effectiveDomMuted ? 'true' : 'false'}
      aria-hidden="true"
      style={{ opacity: active ? 1 : 0, transition: 'opacity 600ms ease' }}
    >
      <video
        ref={(el) => {
          videoRef.current = el;
          setVideoEl((prev) => (prev === el ? prev : el));
        }}
        data-testid="prize-video"
        src={src}
        muted={effectiveDomMuted}
        loop
        playsInline
        autoPlay={active}
        preload="auto"
        className="w-full h-full object-cover"
        onError={() => {
          setFailed(true);
          if (src) onFailed?.(src);
        }}
        onCanPlay={(e) => {
          // slow network: the reveal came before enough data; start as soon as it can play
          if (active && e.currentTarget.paused) startPlayback(e.currentTarget, true);
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background:
            variant === 'hero'
              ? 'linear-gradient(180deg, rgba(4,6,12,0.5) 0%, rgba(4,6,12,0.12) 14%, rgba(4,6,12,0) 24%, rgba(4,6,12,0) 56%, rgba(4,6,12,0.55) 76%, rgba(4,6,12,0.88) 100%)'
              : `linear-gradient(180deg, rgba(4,6,12,${Math.min(0.9, dim + 0.15)}) 0%, rgba(4,6,12,${dim}) 35%, rgba(4,6,12,${dim}) 65%, rgba(4,6,12,${Math.min(0.92, dim + 0.25)}) 100%)`,
        }}
      />
      {patch && (
        <div
          data-testid="prize-video-mark-cover"
          className="absolute rounded-full"
          style={{
            left: patch.left,
            top: patch.top,
            width: patch.size,
            height: patch.size,
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            WebkitMaskImage: 'radial-gradient(circle, #000 45%, transparent 72%)',
            maskImage: 'radial-gradient(circle, #000 45%, transparent 72%)',
          }}
        />
      )}
    </div>
  );
}
