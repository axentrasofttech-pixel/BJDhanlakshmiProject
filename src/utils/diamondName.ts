/**
 * Display name of a Diamond (ZSM) everywhere a Diamond draw is shown: its own name plus the
 * person's full name, e.g. "Diamond — Sandip Karale", "Diamond1 — Praveen Mishra"
 * (hierarchy_users.name / full_name). The numeric id is never part of the visible name.
 */

/** "sandip karale" -> "Sandip Karale" (first letter of each word; the rest is kept as stored). */
export function titleCaseName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function diamondDisplayName(name: unknown, fullName: unknown): string {
  const n = String(name ?? '').trim() || 'Diamond';
  const f = titleCaseName(fullName);
  return f && f.toLowerCase() !== n.toLowerCase() ? `${n} — ${f}` : n;
}

const LEVEL_NAMES: Record<string, string> = { ZSM: 'Diamond', RSM: 'Platinum', ASM: 'Gold', BSM: 'Silver' };

/**
 * Any hierarchy member with its level and the person's name, e.g. "Diamond — Sandip Karale",
 * "Platinum — Ashwath Deshmukh", "Diamond1 — Praveen Mishra" (code name kept when it already
 * names the level), "Gold — Ramesh Patil" (a personal name without a level gets the level first).
 */
export function hierarchyMemberName(role: unknown, name: unknown, fullName: unknown): string {
  const level = LEVEL_NAMES[String(role ?? '').toUpperCase()] || '';
  const n = String(name ?? '').trim() || level;
  const base = diamondDisplayName(n, fullName);
  if (!level || base.toLowerCase().startsWith(level.toLowerCase())) return base;
  return `${level} — ${base}`;
}
