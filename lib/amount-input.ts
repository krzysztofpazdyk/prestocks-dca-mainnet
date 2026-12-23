/**
 * Deposit and withdraw fields keep the typed text.
 * Comma becomes a dot, the same way parseWeeklyDraft reads a weekly amount.
 * Empty or unfinished text ("1.", "abc") is not a number, so it never becomes 0.
 */

export function normalizeDecimalInput(raw: string): string {
  return raw.replace(/[\s\u00a0]/g, "").replace(/,/g, ".");
}

/** Positive finite amount. Empty, junk, and a trailing dot stay null. */
export function parseDecimalAmount(raw: string): number | null {
  const normalized = normalizeDecimalInput(raw.trim());
  if (!normalized) return null;
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Clamp only after blur or submit. Typing itself does not rewrite the field. */
export function clampDecimalAmount(value: number, cap: number | null): number {
  if (cap == null || !Number.isFinite(cap) || cap < 0) return value;
  return value > cap ? cap : value;
}
