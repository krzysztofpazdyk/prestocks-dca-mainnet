/**
 * Admin panel visibility. Hiding the panel is not access control.
 * The program rejects a signer that is not config.authority.
 */

import { PublicKey } from "@solana/web3.js";
import { PROGRAM_CONFIG_DISC } from "@/lib/beta-limits";

/** `ProgramConfig.rent_usdc_per_sol` is a u64 LE at this account offset. */
export const RENT_CAP_OFFSET = 109;
/** Offset plus 8 bytes. Shorter data is unknown. Do not invent a rate. */
export const RENT_CAP_ACCOUNT_LEN = 117;
/**
 * Brief bounds, the same integers as the program constants.
 * µUSDC per 1 SOL on the account. Not a Jupiter price.
 */
export const RENT_CAP_MIN_USD = 100;
export const RENT_CAP_MAX_USD = 1000;

const MICRO_USDC = BigInt(1_000_000);
const RENT_CAP_MIN_RAW = BigInt(RENT_CAP_MIN_USD) * MICRO_USDC;
const RENT_CAP_MAX_RAW = BigInt(RENT_CAP_MAX_USD) * MICRO_USDC;

export function configAuthority(data: Uint8Array | null | undefined): string | null {
  if (!data || data.length < 40) return null;
  for (let i = 0; i < PROGRAM_CONFIG_DISC.length; i++) {
    if (data[i] !== PROGRAM_CONFIG_DISC[i]) return null;
  }
  try {
    return new PublicKey(data.subarray(8, 40)).toBase58();
  } catch {
    return null;
  }
}

export function showAdminPanel(
  wallet: string | null | undefined,
  authority: string | null | undefined,
): boolean {
  if (!wallet || !authority) return false;
  return wallet === authority;
}

function discMatches(data: Uint8Array): boolean {
  for (let i = 0; i < PROGRAM_CONFIG_DISC.length; i++) {
    if (data[i] !== PROGRAM_CONFIG_DISC[i]) return false;
  }
  return true;
}

/**
 * Live ceiling from ProgramConfig, in µUSDC per 1 SOL.
 * A short account or a bad discriminator is unknown (`null`).
 */
export function decodeRentUsdcPerSol(data: Uint8Array | null | undefined): bigint | null {
  if (!data || data.length < RENT_CAP_ACCOUNT_LEN) return null;
  if (!discMatches(data)) return null;
  let raw = BigInt(0);
  for (let i = 0; i < 8; i++) {
    const byte = data[RENT_CAP_OFFSET + i];
    if (byte == null) return null;
    raw |= BigInt(byte) << (BigInt(8) * BigInt(i));
  }
  return raw;
}

/** Digits for the admin field. No grouping, so the same string parses back. */
export function formatRentCapUsd(raw: bigint): string | null {
  if (raw < BigInt(0)) return null;
  const whole = raw / MICRO_USDC;
  const frac = raw % MICRO_USDC;
  if (frac === BigInt(0)) return whole.toString();
  const digits = frac.toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole.toString()}.${digits}`;
}

export type RentCapParse =
  | { ok: true; usdText: string; raw: bigint }
  | { ok: false; reason: "empty" | "format" | "range" };

/**
 * 100 through 1000 USD per SOL, inclusive, at most 6 decimal places.
 * 99.99 and 1000.01 are out of range. The chain value is µUSDC per 1 SOL.
 */
export function parseRentCapUsd(text: string): RentCapParse {
  const compact = text.trim().replace(/[\s\u00a0]/g, "");
  if (!compact) return { ok: false, reason: "empty" };
  if (compact.includes(".") && compact.includes(",")) return { ok: false, reason: "format" };
  const normalized = compact.replace(",", ".");
  if (!/^\d+(\.\d{1,6})?$/.test(normalized)) return { ok: false, reason: "format" };
  const [whole, frac = ""] = normalized.split(".");
  if (!whole || (whole.length > 1 && whole.startsWith("0"))) return { ok: false, reason: "format" };
  const raw = BigInt(whole) * MICRO_USDC + BigInt((frac + "000000").slice(0, 6));
  if (raw < RENT_CAP_MIN_RAW || raw > RENT_CAP_MAX_RAW) return { ok: false, reason: "range" };
  const usdText = formatRentCapUsd(raw);
  if (usdText == null) return { ok: false, reason: "format" };
  return { ok: true, usdText, raw };
}
