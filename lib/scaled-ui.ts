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

const MINT_ACCOUNT_SIZE = 165;
const MINT_ACCOUNT_TYPE = 1;
const SCALED_UI_AMOUNT_TYPE = 25;
const SCALED_UI_AMOUNT_SIZE = 56;

/**
 * Token-2022 mint TLV. Account type sits at byte 165. ScaledUiAmount (type 25)
 * is authority (32) + f64 multiplier + u64 unix timestamp + f64 newMultiplier.
 * Once `nowSec` has reached the timestamp and the next multiplier is positive,
 * that next value is the one in force. No extension means 1, not a guessed split.
 */
export function uiMultiplierFromMintAccount(data: Uint8Array, nowSec: number): number {
  if (data.length < MINT_ACCOUNT_SIZE + 1) return 1;
  if (data[MINT_ACCOUNT_SIZE] !== MINT_ACCOUNT_TYPE) return 1;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = MINT_ACCOUNT_SIZE + 1;
  while (offset + 4 <= data.length) {
    const type = view.getUint16(offset, true);
    const length = view.getUint16(offset + 2, true);
    const start = offset + 4;
    if (start + length > data.length) return 1;
    if (type === SCALED_UI_AMOUNT_TYPE && length >= SCALED_UI_AMOUNT_SIZE) {
      const multiplier = view.getFloat64(start + 32, true);
      const timestamp = Number(view.getBigUint64(start + 40, true));
      const next = view.getFloat64(start + 48, true);
      if (Number.isFinite(next) && next > 0 && nowSec >= timestamp) return next;
      if (Number.isFinite(multiplier) && multiplier > 0) return multiplier;
      return 1;
    }
    offset = start + length;
  }
  return 1;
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
