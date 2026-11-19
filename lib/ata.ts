import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID_STR,
  tokenProgramForMint,
} from "@/lib/universe";

export { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID };

/** ATA for `mint`, using Token-2022 for mainnet PreStocks and SPL Token otherwise. */
export function ataFor(owner: PublicKey | string, mint: PublicKey | string): PublicKey {
  const ownerKey = typeof owner === "string" ? new PublicKey(owner) : owner;
  const mintKey = typeof mint === "string" ? new PublicKey(mint) : mint;
  const program = new PublicKey(tokenProgramForMint(mintKey.toBase58()));
  return getAssociatedTokenAddressSync(
    mintKey,
    ownerKey,
    true,
    program,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

export function tokenProgramIdForMint(mint: PublicKey | string): PublicKey {
  const value = typeof mint === "string" ? mint : mint.toBase58();
  return tokenProgramForMint(value) === TOKEN_2022_PROGRAM_ID_STR
    ? TOKEN_2022_PROGRAM_ID
    : TOKEN_PROGRAM_ID;
}
