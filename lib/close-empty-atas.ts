/**
 * Close an empty PreStocks token account.
 * Harvest withheld tokens first (anyone may), then CloseAccount at raw balance 0.
 */

import {
  createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction,
} from "@solana/spl-token";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { ataFor, tokenProgramIdForMint } from "@/lib/ata";
import { CLOSE_BLOCKED_EN, CLOSE_BLOCKED_PL } from "@/lib/disclosures";
import { tokenProgramForMint, TOKEN_2022_PROGRAM_ID_STR } from "@/lib/universe";

export class TokenAccountNotEmpty extends Error {
  constructor(message = CLOSE_BLOCKED_PL) {
    super(message);
    this.name = "TokenAccountNotEmpty";
  }
}

export function closeBlockedMessage(locale: "pl" | "en" = "pl"): string {
  return locale === "en" ? CLOSE_BLOCKED_EN : CLOSE_BLOCKED_PL;
}

/**
 * Harvest + close. Refuses when raw balance is above zero.
 * SPL mints (USDC) skip harvest and only close.
 */
export function closeEmptyAtaInstructions(
  owner: PublicKey,
  mint: PublicKey,
  rawBalance: bigint,
): TransactionInstruction[] {
  if (rawBalance > BigInt(0)) {
    throw new TokenAccountNotEmpty();
  }
  const ata = ataFor(owner, mint);
  const program = tokenProgramIdForMint(mint);
  const ixs: TransactionInstruction[] = [];
  if (tokenProgramForMint(mint.toBase58()) === TOKEN_2022_PROGRAM_ID_STR) {
    ixs.push(createHarvestWithheldTokensToMintInstruction(mint, [ata], program));
  }
  ixs.push(createCloseAccountInstruction(ata, owner, owner, [], program));
  return ixs;
}
