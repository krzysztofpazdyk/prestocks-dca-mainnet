/**
 * UI multiplier for PreStocks.
 *
 * One source: Jupiter Price API v3 `scaledUiConfig` on the same response as
 * `usdPrice` (price per UI token). Effective multiplier is `newMultiplier`
 * once `newMultiplierEffectiveAt` has passed, otherwise `multiplier`.
 * A missing extension means 1 (no split). This is not stored and is not a price.
 */

function positive(v: unknown): number | null {
  if (typeof v === "boolean" || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function toMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v.trim()) {
    const parsed = Date.parse(v.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function effectiveUiMultiplier(scaled: unknown, nowMs: number): number {
  if (!scaled || typeof scaled !== "object" || Array.isArray(scaled)) return 1;
  const row = scaled as Record<string, unknown>;
  const current = positive(row.multiplier) ?? 1;
  const next = positive(row.newMultiplier);
  const at = toMs(row.newMultiplierEffectiveAt);
  if (next != null && at != null && nowMs >= at) return next;
  return current;
}

/** raw / 10^decimals × multiplier × usdPrice. Null when the live price is missing. */
export function positionValueUsd(
  raw: bigint,
  decimals: number,
  multiplier: number,
  usdPrice: number | null,
): number | null {
  if (usdPrice == null || !Number.isFinite(usdPrice) || usdPrice <= 0) return null;
  if (!Number.isFinite(multiplier) || multiplier <= 0) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const ui = (Number(raw) / 10 ** decimals) * multiplier;
  if (!Number.isFinite(ui)) return null;
  return ui * usdPrice;
}

/** UI token count from a raw Jupiter `outAmount`. */
export function uiTokensFromRaw(raw: bigint, multiplier: number, decimals: number): number {
  return (Number(raw) * multiplier) / 10 ** decimals;
}
