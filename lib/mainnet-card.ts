/**
 * 314-byte mainnet UserConfig. Payload is 306 bytes after the 8-byte discriminator.
 * Prefix through vault_bump matches the 59-byte account. Fields after that are the run card.
 */

import { PublicKey } from "@solana/web3.js";
import { PRESTOCK_DECIMALS, USDC_DECIMALS } from "@/lib/universe";

export const MAINNET_USER_CONFIG_LEN = 314;

export const RUN_STATUS_OPEN = 1;
export const RUN_STATUS_COMPLETE = 2;
export const RUN_STATUS_PARTIAL = 3;

export type MainnetCard = {
  maxSlippageBps: number;
  cardVersion: number;
  hasRun: boolean;
  runIndex: bigint;
  runStatus: number;
  runOrigin: number;
  runOpenTs: bigint;
  runMints: PublicKey[];
  legsDone: number;
  legUsdcIn: bigint[];
  legOutRaw: bigint[];
  legTs: bigint[];
  /** f64 bits. Execution fact, not a live Jupiter price. */
  legUiMultiplierBits: bigint[];
  runFeeUsdc: bigint;
  /** µUSDC refunded from the vault for a token account. Zero means no line. */
  legRentUsdc: number[];
  /** Bit i excludes MintList.entries[i]. Account offset 294. */
  excludeBitmap: Uint8Array;
};

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function readU64(data: Uint8Array, off: number): bigint {
  return viewOf(data).getBigUint64(off, true);
}

function readI64(data: Uint8Array, off: number): bigint {
  return viewOf(data).getBigInt64(off, true);
}

/** Little-endian IEEE-754 bits from the program `ui_multiplier_bits` field. */
export function f64FromBits(bits: bigint): number {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setBigUint64(0, bits, true);
  const value = view.getFloat64(0, true);
  return Number.isFinite(value) ? value : 0;
}

export function f64ToBits(value: number): bigint {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, value, true);
  return view.getBigUint64(0, true);
}

/**
 * Decode the mainnet tail. `data` is the full account (314 bytes).
 * Caller already checked the discriminator and the shared prefix.
 */
export function decodeMainnetCard(data: Uint8Array): MainnetCard {
  if (data.length !== MAINNET_USER_CONFIG_LEN) {
    throw new Error(`UserConfig size ${data.length}`);
  }
  let off = 59;
  const maxSlippageBps = viewOf(data).getUint16(off, true);
  off += 2;
  const cardVersion = data[off];
  off += 1;
  const hasRun = data[off] !== 0;
  off += 1;
  const runIndex = readU64(data, off);
  off += 8;
  const runStatus = data[off];
  off += 1;
  const runOrigin = data[off];
  off += 1;
  const runOpenTs = readI64(data, off);
  off += 8;
  const runMints = [0, 1, 2].map((i) => new PublicKey(data.subarray(off + i * 32, off + (i + 1) * 32)));
  off += 96;
  const legsDone = data[off];
  off += 1;
  const legUsdcIn = [0, 1, 2].map((i) => readU64(data, off + i * 8));
  off += 24;
  const legOutRaw = [0, 1, 2].map((i) => readU64(data, off + i * 8));
  off += 24;
  const legTs = [0, 1, 2].map((i) => readI64(data, off + i * 8));
  off += 24;
  const legUiMultiplierBits = [0, 1, 2].map((i) => readU64(data, off + i * 8));
  off += 24;
  const runFeeUsdc = readU64(data, off);
  off += 8;
  const legRentUsdc = [0, 1, 2].map((i) => viewOf(data).getUint32(off + i * 4, true));
  off += 12;
  const excludeBitmap = Uint8Array.from(data.subarray(off, off + 16));
  return {
    maxSlippageBps,
    cardVersion,
    hasRun,
    runIndex,
    runStatus,
    runOrigin,
    runOpenTs,
    runMints,
    legsDone,
    legUsdcIn,
    legOutRaw,
    legTs,
    legUiMultiplierBits,
    runFeeUsdc,
    legRentUsdc,
    excludeBitmap,
  };
}

/**
 * Executed price in USD per UI token.
 * leg_usdc_in / (leg_out_raw × multiplier / 10^decimals).
 * Not a live quote.
 */
export function executedBuyPriceUsd(
  usdcInRaw: bigint,
  outRaw: bigint,
  multiplierBits: bigint,
  decimals = PRESTOCK_DECIMALS,
): number | null {
  if (outRaw <= BigInt(0) || usdcInRaw < BigInt(0)) return null;
  const multiplier = f64FromBits(multiplierBits);
  if (!(multiplier > 0)) return null;
  const ui = (Number(outRaw) * multiplier) / 10 ** decimals;
  if (!(ui > 0) || !Number.isFinite(ui)) return null;
  const usd = Number(usdcInRaw) / 10 ** USDC_DECIMALS / ui;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}
