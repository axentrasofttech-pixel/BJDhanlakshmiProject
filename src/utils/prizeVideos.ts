import { levelLabel } from './levelLabels';
/**
 * Prize videos for the winners display (operator screen, live screen, every synced device).
 *
 * THE ONE PLACE TO CONFIGURE THEM: add / change an entry below. A prize matches an entry by its id
 * first (`prizeIds`: the prizes table ids, shared by both Diamonds), then, as a backup, when its name
 * contains one of `names` (case-insensitive, e.g. "Mahindra THAR 4x4"). Files live in
 * public/assets/videos/ (served at /assets/videos/...). `src` must be the EXACT file name on disk
 * (lower-case `.mp4`): production runs on a case-sensitive Linux filesystem.
 *
 * Every prize video here plays WITH SOUND while it is on screen (see PrizeVideoBackdrop) and is
 * paused + muted as soon as it is hidden (reveal over, or the browser tab in the background).
 */
export interface PrizeVideoEntry {
  label: string;
  src: string;
  names: string[];
  prizeIds?: number[];
  /** Label of the single-winner reveal (default "WINNER — <LABEL>"). */
  revealLabel?: string;
}

export const PRIZE_VIDEOS: PrizeVideoEntry[] = [
  { label: 'Thar', src: '/assets/videos/thar.mp4', names: ['thar'], prizeIds: [42], revealLabel: 'GRAND PRIZE WINNER' },
  { label: 'Alto', src: '/assets/videos/alto.mp4', names: ['alto'], prizeIds: [44] },
  { label: 'Honda Activa', src: '/assets/videos/activa.mp4', names: ['activa'], prizeIds: [70] },
];

/** Video URL for a prize (by prize id, then by name), or null when the prize has no video. */
export function prizeVideoFor(prizeName?: unknown, prizeId?: unknown): string | null {
  const id = Number(prizeId);
  if (Number.isFinite(id) && id > 0) {
    for (const v of PRIZE_VIDEOS) if (v.prizeIds?.includes(id)) return v.src;
  }
  const name = String(prizeName ?? '').toLowerCase();
  if (name.trim()) {
    for (const v of PRIZE_VIDEOS) {
      if (v.names.some((n) => name.includes(n.toLowerCase()))) return v.src;
    }
  }
  return null;
}

/** True for every configured prize video (Thar, Alto, Honda Activa): they play with their sound. */
export function prizeVideoHasSound(src?: string | null): boolean {
  const s = String(src || '').trim();
  return Boolean(s) && PRIZE_VIDEOS.some((v) => v.src === s);
}

/** The first winner (in display order) whose prize has a video, with its video URL. */
export function firstVideoWinner<T extends { prize_name?: unknown; prize_id?: unknown }>(
  winners: T[] | null | undefined
): { winner: T; src: string } | null {
  for (const w of winners || []) {
    const src = prizeVideoFor(w?.prize_name, w?.prize_id);
    if (src) return { winner: w, src };
  }
  return null;
}

/** The config entry whose video a prize uses, or null. */
export function prizeVideoEntryFor(prizeName?: unknown, prizeId?: unknown): PrizeVideoEntry | null {
  const src = prizeVideoFor(prizeName, prizeId);
  return src ? PRIZE_VIDEOS.find((v) => v.src === src) || null : null;
}

/** "GRAND PRIZE WINNER" (Thar), "WINNER — HONDA ACTIVA", "WINNER — ALTO". */
export function prizeRevealLabel(prizeName?: unknown, prizeId?: unknown): string {
  const e = prizeVideoEntryFor(prizeName, prizeId);
  if (e?.revealLabel) return e.revealLabel;
  const name = e?.label || String(prizeName || '').trim();
  return name ? `WINNER — ${name.toUpperCase()}` : 'WINNER';
}

/** "Diamond — Sandip Karale: Thar (grand prize)" -> "Diamond — Sandip Karale" (the part before ':'). */
export function revealScopeText(scopeName?: unknown): string {
  return String(scopeName || '').split(':')[0].trim();
}

/**
 * Line 3 of the reveal header: the winner's OTHER levels, top-down, always starting with Diamond and
 * never repeating the draw's own level (line 2 already shows it):
 *   Diamond draw  -> "Platinum: … · Gold: … · Silver: …"
 *   Platinum draw -> "Diamond: … · Gold: … · Silver: …"
 *   Gold draw     -> "Diamond: … · Platinum: … · Silver: …"
 *   Silver draw   -> "Diamond: … · Platinum: … · Gold: …"
 * Names as the server sends them (reveal_*_name: as stored in hierarchy_users, like the scope line).
 */
export function revealHierarchyText(
  w?: { reveal_diamond_name?: unknown; reveal_platinum_name?: unknown; reveal_gold_name?: unknown; reveal_silver_name?: unknown } | null,
  drawLevel?: string | null
): string {
  if (!w) return '';
  const own = String(drawLevel || '').trim().toUpperCase();
  return ([['ZSM', w.reveal_diamond_name], ['RSM', w.reveal_platinum_name], ['ASM', w.reveal_gold_name], ['BSM', w.reveal_silver_name]] as const)
    .filter(([code]) => code !== own)
    .map(([code, name]) => [levelLabel(code), String(name ?? '').trim()])
    .filter(([, name]) => name)
    .map(([label, name]) => `${label}: ${name}`)
    .join(' · ');
}
