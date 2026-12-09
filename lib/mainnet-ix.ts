/**
 * Mainnet instructions the devnet IDL cannot build.
 * Discriminators match idl/predca-mainnet.json.
 */

import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { mintListPda } from "@/lib/mint-list";

export const SET_DAILY_BUDGET_DISC = Uint8Array.from([234, 84, 236, 73, 66, 3, 94, 52]);
export const SET_EXCLUSIONS_DISC = Uint8Array.from([162, 137, 179, 109, 85, 162, 88, 9]);
export const INIT_MINT_LIST_DISC = Uint8Array.from([231, 162, 47, 253, 4, 10, 149, 203]);
export const ADD_MINT_DISC = Uint8Array.from([171, 222, 111, 37, 60, 166, 208, 108]);
export const RETIRE_MINT_DISC = Uint8Array.from([20, 141, 232, 95, 39, 103, 243, 236]);
export const INITIALIZE_USER_DISC = Uint8Array.from([111, 17, 185, 250, 60, 122, 38, 254]);
export const SET_RENT_CAP_DISC = Uint8Array.from([196, 192, 4, 147, 40, 160, 65, 118]);

export const EMPTY_MINT_LIST_RENT = 716_280;
export const MINT_ENTRY_RENT = 167_640;

function configPda(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0];
}

export function setDailyBudgetInstruction(
  programId: PublicKey,
  owner: PublicKey,
  userConfig: PublicKey,
  raw: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(16);
  Buffer.from(SET_DAILY_BUDGET_DISC).copy(data, 0);
  data.writeBigUInt64LE(raw, 8);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: userConfig, isSigner: false, isWritable: true },
    ],
    data,
  });
}

export function setExclusionsInstruction(
  programId: PublicKey,
  owner: PublicKey,
  userConfig: PublicKey,
  bitmap: Uint8Array,
): TransactionInstruction {
  if (bitmap.length !== 16) throw new Error("exclude bitmap must be 16 bytes");
  const data = Buffer.alloc(24);
  Buffer.from(SET_EXCLUSIONS_DISC).copy(data, 0);
  Buffer.from(bitmap).copy(data, 8);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: userConfig, isSigner: false, isWritable: true },
    ],
    data,
  });
}

export function initMintListInstruction(
  programId: PublicKey,
  authority: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: true },
      { pubkey: configPda(programId), isSigner: false, isWritable: false },
      { pubkey: mintListPda(programId), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(INIT_MINT_LIST_DISC),
  });
}

export function addMintInstruction(
  programId: PublicKey,
  authority: PublicKey,
  mint: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: true },
      { pubkey: configPda(programId), isSigner: false, isWritable: false },
      { pubkey: mintListPda(programId), isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(ADD_MINT_DISC),
  });
}

export function setRentCapInstruction(
  programId: PublicKey,
  authority: PublicKey,
  rentUsdcPerSol: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(16);
  Buffer.from(SET_RENT_CAP_DISC).copy(data, 0);
  data.writeBigUInt64LE(rentUsdcPerSol, 8);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: configPda(programId), isSigner: false, isWritable: true },
    ],
    data,
  });
}

export function retireMintInstruction(
  programId: PublicKey,
  authority: PublicKey,
  mint: PublicKey,
): TransactionInstruction {
  const data = Buffer.alloc(40);
  Buffer.from(RETIRE_MINT_DISC).copy(data, 0);
  Buffer.from(mint.toBytes()).copy(data, 8);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: configPda(programId), isSigner: false, isWritable: false },
      { pubkey: mintListPda(programId), isSigner: false, isWritable: true },
    ],
    data,
  });
}

export function emptyExcludeBitmap(): Uint8Array {
  return new Uint8Array(16);
}

export function bitmapWithBit(bitmap: Uint8Array, index: number, on: boolean): Uint8Array {
  const next = new Uint8Array(16);
  next.set(bitmap.subarray(0, Math.min(16, bitmap.length)));
  if (index < 0 || index >= 128) return next;
  const byte = index >> 3;
  const mask = 1 << (index & 7);
  if (on) next[byte] |= mask;
  else next[byte] &= ~mask & 0xff;
  return next;
}

