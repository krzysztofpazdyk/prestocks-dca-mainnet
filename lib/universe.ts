/**
 * Shared types and program addresses.
 * The token list lives in the on-chain MintList (`lib/token-registry.ts`).
 */

import { isListedMint, nameForMint as registryName } from "@/lib/token-registry";

/**
 * Post-IPO reference tokens for the premium denominator.
 * They do not create products, price-panel rows, or ranks.
 * SpaceX primary is xStocks SPCXx; backup is Backpack SPCX.
 * Jupiter `usdPrice` is already on the post 5:1 split scale.
 */
export const REFERENCE_MINTS: Record<string, { primary: string; backup: string }> = {
  SpaceX: {
    primary: "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8",
    backup: "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb",
  },
};

/**
 * Names treated as near an IPO for the +8 ranking bonus.
 * SpaceX has been listed since 2026-06-12, so the list stays empty until
 * company data says a name is `announced` inside the next 90 days.
 */
export const NEAR_IPO_NAMES: readonly string[] = [];

export type PrestocksProduct = {
  name: string;
  symbol: string;
  mint: string;
  token_price_usd: number | null;
  mark_price_usd: number | null;
  premium_pct: number | null;
  premium_source: string;
  market_cap_usd?: number | null;
  holders?: number | null;
  volume_cum_usd?: number | null;
  txn_count?: number | null;
  change_30d_pct?: number | null;
  near_ipo: boolean;
  /** True when the underlying company has already IPO'd (from metrics if present). */
  ipo_completed?: boolean;
  /**
   * True when the known deadline has already passed (vs ranking/buy time).
   * Live /api/metrics often omits dates — no date means no deadline (do not invent).
   */
  deadline_invalid?: boolean;
  /** Known expiry as epoch ms. Null/omitted = no known deadline. */
  deadline_at?: number | null;
};

export type RankRow = PrestocksProduct & {
  score: number;
  score_raw?: number | null;
  confidence?: number | null;
};

export type RankResult = {
  mode: "hosted_jev" | "byok_ai";
  sourceLabel: string;
  pipeline: string[];
  top3: RankRow[];
  scores: RankRow[];
  products: PrestocksProduct[];
  choice?: { choice?: string; confidence?: number | null };
  grok?: { skipped: boolean; reason?: string; summary?: string };
  error?: string;
  fetchedAt: string;
};

/** Token-2022 program. Mainnet PreStocks use this, not SPL Token. */
export const TOKEN_2022_PROGRAM_ID_STR = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** SPL Token program. USDC and devnet mock mints stay here. */
export const TOKEN_PROGRAM_ID_STR = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Mainnet USDC mint. Not a PreStock and not a price. */
export const USDC_MAINNET_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** PreStocks raw decimals. UI amount is raw / 10^9 × the Jupiter multiplier. */
export const PRESTOCK_DECIMALS = 9;

export const USDC_DECIMALS = 6;

/**
 * Token program for an ATA.
 * A mint on the loaded list (active or retired) is Token-2022.
 * USDC, devnet mocks, and reference mints stay SPL Token.
 * An empty registry treats unknown mints as SPL. Buys stay blocked until the list loads.
 */
export function tokenProgramForMint(mint: string): string {
  return isListedMint(mint) ? TOKEN_2022_PROGRAM_ID_STR : TOKEN_PROGRAM_ID_STR;
}

export function nameForMint(mint: string): string | null {
  return registryName(mint);
}
