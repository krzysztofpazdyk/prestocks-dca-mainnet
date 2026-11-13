/** Active PreStocks DCA universe — xAI mint excluded. */

export const XAI_MINT = "PreC1KtJ1sBPPqaeeqL6Qb15GTLCYVvyYEwxhdfTwfx";

export const MINTS: Record<string, string> = {
  Anthropic: "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw",
  OpenAI: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF",
  Anduril: "PresTj4Yc2bAR197Er7wz4UUKSfqt6FryBEdAriBoQB",
  Neuralink: "PrekqLJvJ3qVdXmBGDiexvwUTF4rLFDa6HWS4HJbw9S",
  FigureAI: "PreZad18qfPtbxNpMtMuAuX2zVpvkEU8DnJx56faCWd",
  Kalshi: "PreLWGkkeqG1s4HEfFZSy9moCrJ7btsHuUtfcCeoRua",
  Polymarket: "Pre8AREmFPtoJFT8mQSXQLh56cwJmM7CFDRuoGBZiUP",
  SpaceX: "PreANxuXjsy2pvisWWMNB6YaJNzr7681wJJr2rHsfTh",
};

/**
 * Post-IPO reference tokens for the premium denominator.
 * Not part of `MINTS`: they do not create products, price-panel rows, or ranks.
 * SpaceX primary is xStocks SPCXx; backup is Backpack SPCX.
 * Jupiter `usdPrice` is already on the post 5:1 split scale.
 */
export const REFERENCE_MINTS: Record<string, { primary: string; backup: string }> = {
  SpaceX: {
    primary: "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8",
    backup: "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb",
  },
};

export const SYMBOL_BY_NAME: Record<string, string> = {
  Anthropic: "ANTHROPIC",
  OpenAI: "OPENAI",
  Anduril: "ANDURIL",
  Neuralink: "NEURALINK",
  FigureAI: "FIGUREAI",
  Kalshi: "KALSHI",
  Polymarket: "POLYMARKET",
  SpaceX: "SPACEX",
};

/**
 * Names treated as near an IPO for the +8 ranking bonus.
 * SpaceX has been listed since 2026-06-12, so the list stays empty until
 * company data says a name is `announced` inside the next 90 days.
 */
export const NEAR_IPO_NAMES: readonly string[] = [];

export const HOLDING_COLORS: Record<string, string> = {
  Anthropic: "#14b8a6",
  OpenAI: "#8b5cf6",
  Anduril: "#22d3ee",
  Neuralink: "#a78bfa",
  FigureAI: "#2dd4bf",
  Kalshi: "#67e8f9",
  Polymarket: "#c4b5fd",
  SpaceX: "#5eead4",
};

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

const PRESTOCK_MINT_SET = new Set(Object.values(MINTS));

/**
 * Token program for an ATA.
 * The eight `MINTS` values are mainnet PreStocks (Token-2022).
 * Everything else (USDC, devnet mocks, reference mints, tests) is SPL Token.
 */
export function tokenProgramForMint(mint: string): string {
  return PRESTOCK_MINT_SET.has(mint) ? TOKEN_2022_PROGRAM_ID_STR : TOKEN_PROGRAM_ID_STR;
}

export function nameForMint(mint: string): string | null {
  for (const [name, value] of Object.entries(MINTS)) {
    if (value === mint) return name;
  }
  return null;
}
