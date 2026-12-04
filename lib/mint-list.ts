/**
 * On-chain MintList (seeds ["mint_list"]). The front does not ship a token list.
 * A missing account is an empty list.
 */

import { PublicKey } from "@solana/web3.js";
import { PREDCA_MAINNET_PROGRAM } from "@/lib/program-ids";

export const MINT_LIST_DISC = Uint8Array.from([138, 34, 30, 123, 29, 32, 204, 102]);
export const MINT_LIST_ENTRY_LEN = 33;
export const MAX_MINT_LIST_LEN = 128;

/** PreStocks issuer. The program rejects any other mint authority. */
export const PRESTOCKS_MINT_AUTHORITY = "WV9PJN7XTmTLVwbutCLFxp8TyePee6Xq5mRq6Fti5Wc";

export const TOKEN_2022_OWNER = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** Account data length, discriminator included. Rent is (128 + n) × 5080. */
export function mainnetRentLamports(dataLen: number): number {
  return (128 + dataLen) * 5080;
}

export function mintListDataLen(entries: number): number {
  return 8 + 1 + 4 + MINT_LIST_ENTRY_LEN * entries;
}

export function mintListPda(programId: PublicKey = new PublicKey(PREDCA_MAINNET_PROGRAM)): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("mint_list")], programId)[0];
}

export type MintListEntry = {
  mint: PublicKey;
  active: boolean;
  index: number;
};

export type DecodedMintList = {
  bump: number;
  entries: MintListEntry[];
};

export function decodeMintList(data: Uint8Array): DecodedMintList | null {
  if (data.length < 13) return null;
  for (let i = 0; i < MINT_LIST_DISC.length; i++) {
    if (data[i] !== MINT_LIST_DISC[i]) return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = view.getUint32(9, true);
  if (count > MAX_MINT_LIST_LEN) return null;
  if (data.length < 13 + count * MINT_LIST_ENTRY_LEN) return null;
  const entries: MintListEntry[] = [];
  let off = 13;
  for (let i = 0; i < count; i++) {
    entries.push({
      mint: new PublicKey(data.subarray(off, off + 32)),
      active: data[off + 32] !== 0,
      index: i,
    });
    off += MINT_LIST_ENTRY_LEN;
  }
  return { bump: data[8], entries };
}

/** Token-2022 mint authority. `None` and a short account are null. */
export function readMintAuthority(data: Uint8Array): string | null {
  if (data.length < 36) return null;
  const tag = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
  if (tag !== 1) return null;
  return new PublicKey(data.subarray(4, 36)).toBase58();
}

/**
 * Add is allowed only for a Token-2022 mint whose authority is the PreStocks issuer.
 * The button stays disabled otherwise. The program is still the enforcer.
 */
export function mintAcceptableForAdd(owner: string, data: Uint8Array): boolean {
  if (owner !== TOKEN_2022_OWNER) return false;
  if (data.length < 166 || data[165] !== 1) return false;
  return readMintAuthority(data) === PRESTOCKS_MINT_AUTHORITY;
}
