/**
 * Price-reference deposit (seeds ["price_ref", owner, mint]).
 * The 30-day cutoff is deposit staleness, not a purchase-run window.
 * The program does not enforce this date.
 */

import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PREDCA_MAINNET_PROGRAM } from "@/lib/program-ids";

export const PRICE_REF_STALE_DAYS = 30;
export const PRICE_REF_DATA_LEN = 89;
export const PRICE_REF_RENT_LAMPORTS = 1_102_360;
export const PRICE_REF_DISC = Uint8Array.from([30, 32, 178, 102, 135, 195, 18, 83]);
export const CLOSE_PRICE_REF_DISC = Uint8Array.from([243, 149, 83, 13, 209, 59, 164, 231]);
export const PRICE_REF_BATCH = 8;

const DAY_SECS = 24 * 60 * 60;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 for an RPC memcmp filter. Not a key. */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58[digits[i]];
  return out;
}

export type PriceRefDecoded = {
  owner: PublicKey;
  mint: PublicKey;
  priceE9: bigint;
  lastBuyTs: bigint;
  bump: number;
};

export type ListedMint = {
  mint: string;
  active: boolean;
  index: number;
};

export function priceRefPda(
  owner: PublicKey,
  mint: PublicKey,
  programId: PublicKey = new PublicKey(PREDCA_MAINNET_PROGRAM),
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("price_ref"), owner.toBuffer(), mint.toBuffer()],
    programId,
  );
}

export function decodePriceRef(data: Uint8Array): PriceRefDecoded | null {
  if (data.length < PRICE_REF_DATA_LEN) return null;
  for (let i = 0; i < PRICE_REF_DISC.length; i++) {
    if (data[i] !== PRICE_REF_DISC[i]) return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    owner: new PublicKey(data.subarray(8, 40)),
    mint: new PublicKey(data.subarray(40, 72)),
    priceE9: view.getBigUint64(72, true),
    lastBuyTs: view.getBigInt64(80, true),
    bump: data[88],
  };
}

export function excludeBit(bitmap: Uint8Array, index: number): boolean {
  if (index < 0 || index >= 128 || bitmap.length < 16) return false;
  return (bitmap[index >> 3] & (1 << (index & 7))) !== 0;
}

export type DepositStatus = "active" | "retired" | "offList" | "excluded" | "stale";

export function depositStatuses(
  mint: string,
  lastBuyTs: bigint | number,
  list: readonly ListedMint[],
  bitmap: Uint8Array,
  nowSec: number,
): DepositStatus[] {
  const entry = list.find((row) => row.mint === mint);
  const out: DepositStatus[] = [];
  if (!entry) out.push("offList");
  else if (!entry.active) out.push("retired");
  else out.push("active");
  if (entry && excludeBit(bitmap, entry.index)) out.push("excluded");
  const ts = typeof lastBuyTs === "bigint" ? Number(lastBuyTs) : lastBuyTs;
  if (nowSec - ts >= PRICE_REF_STALE_DAYS * DAY_SECS) out.push("stale");
  return out;
}

/**
 * Close when the token is retired, missing from the list, excluded, or
 * last bought at least 30 days ago. Exactly 30 days is included.
 */
export function isRecoverablePriceRef(
  mint: string,
  lastBuyTs: bigint | number,
  list: readonly ListedMint[],
  bitmap: Uint8Array,
  nowSec: number,
): boolean {
  const entry = list.find((row) => row.mint === mint);
  if (!entry || !entry.active) return true;
  if (excludeBit(bitmap, entry.index)) return true;
  const ts = typeof lastBuyTs === "bigint" ? Number(lastBuyTs) : lastBuyTs;
  return nowSec - ts >= PRICE_REF_STALE_DAYS * DAY_SECS;
}

export function batchesOf<T>(items: readonly T[], size = PRICE_REF_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function closePriceRefInstruction(
  programId: PublicKey,
  owner: PublicKey,
  priceRef: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: priceRef, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(CLOSE_PRICE_REF_DISC),
  });
}

export function withRemainingAccounts(
  ix: TransactionInstruction,
  extra: readonly PublicKey[],
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ix.programId,
    keys: [
      ...ix.keys,
      ...extra.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
    ],
    data: Buffer.from(ix.data),
  });
}

