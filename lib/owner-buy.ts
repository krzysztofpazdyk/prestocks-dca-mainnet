/**
 * Owner-signed manual buy. The wallet is the only signer and the fee payer.
 * Quote and min_out come only from Jupiter /swap/v2/build.
 * noir does not compute min_out.
 */

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { ataFor, tokenProgramIdForMint } from "@/lib/ata";
import {
  AUTO_RUN_BLOCK_EN,
  AUTO_RUN_BLOCK_PL,
  FEE_DISCLOSURE_EN,
  FEE_DISCLOSURE_PL,
  PARTIAL_RUN_EN,
  PARTIAL_RUN_PL,
  PAUSED_EN,
  PAUSED_PL,
  PRICE_UNAVAILABLE_EN,
  PRICE_UNAVAILABLE_PL,
  SLIPPAGE_EN,
  SLIPPAGE_PL,
} from "@/lib/disclosures";
import {
  RUN_STATUS_COMPLETE,
  RUN_STATUS_OPEN,
  RUN_STATUS_PARTIAL,
} from "@/lib/mainnet-card";
import { uiTokensFromRaw } from "@/lib/scaled-ui";
import {
  PRESTOCK_DECIMALS,
  USDC_DECIMALS,
  USDC_MAINNET_MINT,
  nameForMint,
} from "@/lib/universe";

export const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const JUP_BUILD_URL = "https://api.jup.ag/swap/v2/build";

/** sha256("global:owner_buy_leg")[0..8] */
export const OWNER_BUY_LEG_DISC = Uint8Array.from([234, 12, 39, 232, 198, 114, 66, 194]);

const DISC_ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]);
const DISC_SHARED_ACCOUNTS_ROUTE_V2 = Uint8Array.from([209, 152, 83, 147, 124, 254, 216, 233]);
const DISC_ROUTE = Uint8Array.from([229, 23, 203, 151, 122, 227, 173, 42]);
const DISC_SHARED_ACCOUNTS_ROUTE = Uint8Array.from([193, 32, 155, 51, 65, 214, 156, 129]);

export const MAX_BYTES_STEPS = [850, 750, 650] as const;
export const PACKET_LIMIT = 1232;
export const QUOTE_MAX_AGE_MS = 30_000;
export const LEG_GAP_MS = 2_000;
export const DEFAULT_SLIPPAGE_BPS = 50;
export const DEFAULT_CU_PRICE = 1_000;
export const RUN_WINDOW_SEC = 86_400;

const ORIGIN_AUTO = 1;
const ORIGIN_MANUAL = 2;

export class OwnerBuyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OwnerBuyError";
    this.code = code;
  }
}

export type RunSnap = {
  hasRun: boolean;
  runIndex: bigint;
  runStatus: number;
  runOrigin: number;
  runOpenTs: bigint;
  runMints: string[];
  legsDone: number;
  weeklyBudget: bigint;
  maxSlippageBps: number;
};

export type BuyPlan =
  | {
      kind: "open" | "continue";
      runIndex: bigint;
      legs: number[];
      mints: string[];
      usdcRaw: bigint;
      slippageBps: number;
    }
  | { kind: "blocked"; messagePl: string; messageEn: string }
  | { kind: "done" };

export function missingLegs(legsDone: number): number[] {
  const out: number[] = [];
  for (let leg = 0; leg < 3; leg++) {
    if ((legsDone & (1 << leg)) === 0) out.push(leg);
  }
  return out;
}

export function quoteSlippageBps(userBps: number): number {
  if (!Number.isInteger(userBps) || userBps <= 0) return DEFAULT_SLIPPAGE_BPS;
  return Math.min(DEFAULT_SLIPPAGE_BPS, userBps);
}

export function legUsdcRaw(weeklyBudget: bigint): bigint {
  if (weeklyBudget <= BigInt(0)) return BigInt(0);
  return weeklyBudget / BigInt(3);
}

/**
 * Next run, or the missing legs of an open manual run younger than 24h.
 * An open automatic run younger than 24h blocks. No service name in the copy.
 */
export function planManualBuy(
  card: RunSnap | null,
  requestedMints: readonly string[],
  nowSec: number,
): BuyPlan {
  const mints = [...requestedMints];
  if (mints.length !== 3 || new Set(mints).size !== 3) {
    throw new OwnerBuyError("mints", "Need three different tokens");
  }
  const slippageBps = quoteSlippageBps(card?.maxSlippageBps ?? 0);
  const budget = card?.weeklyBudget ?? BigInt(0);
  const usdcRaw = legUsdcRaw(budget);
  const fresh = (runIndex: bigint): BuyPlan => ({
    kind: "open",
    runIndex,
    legs: [0, 1, 2],
    mints,
    usdcRaw,
    slippageBps,
  });

  if (!card || !card.hasRun || card.runStatus === RUN_STATUS_COMPLETE || card.runStatus === RUN_STATUS_PARTIAL) {
    const runIndex = !card || !card.hasRun ? BigInt(0) : card.runIndex + BigInt(1);
    return fresh(runIndex);
  }

  const openAge = nowSec - Number(card.runOpenTs);
  const stillOpen = card.runStatus === RUN_STATUS_OPEN && openAge < RUN_WINDOW_SEC;
  if (stillOpen) {
    if (card.runOrigin === ORIGIN_AUTO) {
      return { kind: "blocked", messagePl: AUTO_RUN_BLOCK_PL, messageEn: AUTO_RUN_BLOCK_EN };
    }
    if (card.runOrigin === ORIGIN_MANUAL) {
      const legs = missingLegs(card.legsDone);
      if (legs.length === 0) return { kind: "done" };
      return {
        kind: "continue",
        runIndex: card.runIndex,
        legs,
        mints: card.runMints.length === 3 ? [...card.runMints] : mints,
        usdcRaw,
        slippageBps,
      };
    }
  }

  if (card.runStatus === RUN_STATUS_OPEN && openAge >= RUN_WINDOW_SEC) {
    return fresh(card.runIndex + BigInt(1));
  }
  return fresh(card.hasRun ? card.runIndex + BigInt(1) : BigInt(0));
}

export function progressLabel(
  card: RunSnap,
  nowSec: number,
  locale: "pl" | "en" = "pl",
): string | null {
  if (!card.hasRun || card.runStatus === RUN_STATUS_COMPLETE) return null;
  const done = [0, 1, 2].filter((leg) => (card.legsDone & (1 << leg)) !== 0).length;
  const age = nowSec - Number(card.runOpenTs);
  if (card.runStatus === RUN_STATUS_OPEN && age >= RUN_WINDOW_SEC && done < 3) {
    return locale === "en" ? PARTIAL_RUN_EN : PARTIAL_RUN_PL;
  }
  if (card.runStatus === RUN_STATUS_PARTIAL) {
    return locale === "en" ? PARTIAL_RUN_EN : PARTIAL_RUN_PL;
  }
  if (done > 0 && done < 3) {
    return locale === "en" ? `${done}/3 tokens bought` : `${done}/3 tokenów kupione`;
  }
  return null;
}

export function mapBuyError(err: unknown, locale: "pl" | "en" = "pl"): string {
  const text = errorText(err);
  const code = errorCode(err, text);
  if (code === 6015 || /SlippageExceeded/.test(text)) {
    return locale === "en" ? SLIPPAGE_EN : SLIPPAGE_PL;
  }
  if (code === 6012 || /\bPaused\b/.test(text)) {
    return locale === "en" ? PAUSED_EN : PAUSED_PL;
  }
  if (code === 6017 || /RunInProgress/.test(text)) {
    return locale === "en" ? AUTO_RUN_BLOCK_EN : AUTO_RUN_BLOCK_PL;
  }
  if (code === 6018 || /LegAlreadyDone/.test(text)) {
    return locale === "en" ? "This leg is already bought." : "Ta noga jest już kupiona.";
  }
  if (code === 6002 || /InsufficientVault/.test(text)) {
    return locale === "en" ? "Not enough USDC in the vault." : "Za mało USDC w vaultcie.";
  }
  if (code === 6013 || /BadJupiterIx/.test(text)) {
    return locale === "en" ? "The swap route was rejected." : "Trasa swapu została odrzucona.";
  }
  if (code === 6020 || /RunOriginMismatch/.test(text)) {
    return locale === "en" ? AUTO_RUN_BLOCK_EN : AUTO_RUN_BLOCK_PL;
  }
  if (/JupiterUnavailable|Cena niedostępna|Price unavailable/.test(text)) {
    return locale === "en" ? PRICE_UNAVAILABLE_EN : PRICE_UNAVAILABLE_PL;
  }
  if (code != null && EXTRA_BUY_ERRORS[code]) {
    const row = EXTRA_BUY_ERRORS[code];
    return locale === "en" ? row.en : row.pl;
  }
  return locale === "en" ? "The purchase failed." : "Zakup nie powiódł się.";
}

const EXTRA_BUY_ERRORS: Record<number, { pl: string; en: string }> = {
  6016: {
    pl: "Spadek USDC w vaultcie nie zgadza się z kwotą nogi.",
    en: "The vault USDC decrease does not match the leg amount.",
  },
  6019: {
    pl: "Numer nogi musi być 0, 1 albo 2.",
    en: "The leg index must be 0, 1, or 2.",
  },
  6021: {
    pl: "Najpierw wstrzymaj zakupy, potem zamknij konfigurację.",
    en: "Pause purchases before closing the configuration.",
  },
  6022: {
    pl: "Ten token nie jest na liście PreStocks.",
    en: "This token is not on the PreStocks list.",
  },
  6023: {
    pl: "Otwarty zakup jest starszy niż 24 godziny.",
    en: "The open purchase is older than 24 hours.",
  },
};

function errorText(err: unknown): string {
  if (err instanceof Error) return `${err.message}\n${JSON.stringify(err)}`;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? "";
  } catch {
    return String(err ?? "");
  }
}

function errorCode(err: unknown, text: string): number | null {
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "number") return code;
    const number = (err as { error?: { errorCode?: { number?: unknown } } }).error?.errorCode?.number;
    if (typeof number === "number") return number;
  }
  const anchor = text.match(/Error Number:\s*(\d+)/);
  if (anchor) return Number(anchor[1]);
  const custom = text.match(/custom program error:\s*0x([0-9a-fA-F]+)/);
  if (custom) return Number.parseInt(custom[1], 16);
  return null;
}

export type JupAccount = { pubkey: string; isSigner: boolean; isWritable: boolean };

export type JupBuild = {
  programId: string;
  accounts: JupAccount[];
  data: Uint8Array;
  outAmount: bigint;
  otherAmountThreshold: bigint;
  inputMint: string | null;
  outputMint: string | null;
  inAmount: bigint | null;
  lookupTables: Record<string, string[]>;
};

function discEquals(data: Uint8Array, disc: Uint8Array): boolean {
  if (data.length < disc.length) return false;
  for (let i = 0; i < disc.length; i++) if (data[i] !== disc[i]) return false;
  return true;
}

export function sourceIndexForSwap(data: Uint8Array): number {
  if (discEquals(data, DISC_ROUTE_V2)) return 1;
  if (discEquals(data, DISC_SHARED_ACCOUNTS_ROUTE_V2)) return 2;
  if (discEquals(data, DISC_ROUTE)) return 2;
  if (discEquals(data, DISC_SHARED_ACCOUNTS_ROUTE)) return 3;
  throw new OwnerBuyError("route", "Unsupported swap instruction");
}

function asBigint(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

export function jupBuildUrl(args: {
  inputMint?: string;
  outputMint: string;
  amount: bigint;
  taker: string;
  destinationTokenAccount: string;
  slippageBps: number;
  maxBytes: number;
}): string {
  const q = new URLSearchParams({
    inputMint: args.inputMint ?? USDC_MAINNET_MINT,
    outputMint: args.outputMint,
    amount: args.amount.toString(),
    taker: args.taker,
    destinationTokenAccount: args.destinationTokenAccount,
    slippageBps: String(args.slippageBps),
    maxBytes: String(args.maxBytes),
  });
  return `${JUP_BUILD_URL}?${q.toString()}`;
}

export function parseJupBuild(
  raw: unknown,
  expect: { outputMint: string; amount: bigint; inputMint?: string },
): JupBuild {
  if (!raw || typeof raw !== "object") {
    throw new OwnerBuyError("jupiter", PRICE_UNAVAILABLE_PL);
  }
  const body = raw as Record<string, unknown>;
  const swap = body.swapInstruction as Record<string, unknown> | undefined;
  if (!swap || typeof swap !== "object") {
    throw new OwnerBuyError("jupiter", PRICE_UNAVAILABLE_PL);
  }
  const programId = String(swap.programId ?? "");
  if (programId !== JUPITER_V6) {
    throw new OwnerBuyError("program", "Swap program rejected");
  }
  const accountsIn = Array.isArray(swap.accounts) ? swap.accounts : [];
  const accounts: JupAccount[] = accountsIn.map((row) => {
    const acc = row as Record<string, unknown>;
    return {
      pubkey: String(acc.pubkey ?? ""),
      isSigner: acc.isSigner === true,
      isWritable: acc.isWritable === true,
    };
  });
  const dataField = swap.data;
  const data =
    typeof dataField === "string"
      ? Uint8Array.from(Buffer.from(dataField, "base64"))
      : dataField instanceof Uint8Array
        ? dataField
        : new Uint8Array();
  if (data.length < 8 || accounts.length === 0) {
    throw new OwnerBuyError("jupiter", PRICE_UNAVAILABLE_PL);
  }
  sourceIndexForSwap(data);
  const outAmount = asBigint(body.outAmount);
  const minOut = asBigint(body.otherAmountThreshold);
  if (outAmount == null || minOut == null) {
    throw new OwnerBuyError("jupiter", PRICE_UNAVAILABLE_PL);
  }
  const inputMint = typeof body.inputMint === "string" ? body.inputMint : null;
  const outputMint = typeof body.outputMint === "string" ? body.outputMint : null;
  const inAmount = asBigint(body.inAmount);
  const expectIn = expect.inputMint ?? USDC_MAINNET_MINT;
  if (inputMint && inputMint !== expectIn) throw new OwnerBuyError("mint", "Unexpected input mint");
  if (outputMint && outputMint !== expect.outputMint) throw new OwnerBuyError("mint", "Unexpected output mint");
  if (inAmount != null && inAmount !== expect.amount) throw new OwnerBuyError("amount", "Unexpected amount");
  const lookup = body.addressesByLookupTableAddress;
  const lookupTables: Record<string, string[]> = {};
  if (lookup && typeof lookup === "object" && !Array.isArray(lookup)) {
    for (const [key, value] of Object.entries(lookup as Record<string, unknown>)) {
      if (Array.isArray(value)) lookupTables[key] = value.map((item) => String(item));
    }
  }
  const rewritten = accounts.map((acc) => ({ ...acc }));
  return {
    programId,
    accounts: rewritten,
    data,
    outAmount,
    otherAmountThreshold: minOut,
    inputMint,
    outputMint,
    inAmount,
    lookupTables,
  };
}

/** Replace the Jupiter source token account with the USDC vault. */
export function rewriteVaultSource(build: JupBuild, vault: PublicKey): JupAccount[] {
  const index = sourceIndexForSwap(build.data);
  if (!build.accounts[index]) throw new OwnerBuyError("route", "Swap source missing");
  return build.accounts.map((acc, i) =>
    i === index ? { ...acc, pubkey: vault.toBase58(), isSigner: false } : { ...acc, isSigner: false },
  );
}

export function encodeOwnerBuyData(args: {
  runIndex: bigint;
  leg: number;
  mints: readonly string[];
  quotedOut: bigint;
  minOut: bigint;
  jupData: Uint8Array;
}): Uint8Array {
  const jup = args.jupData;
  const buf = Buffer.alloc(8 + 8 + 1 + 96 + 8 + 8 + 4 + jup.length);
  Buffer.from(OWNER_BUY_LEG_DISC).copy(buf, 0);
  buf.writeBigUInt64LE(args.runIndex, 8);
  buf.writeUInt8(args.leg, 16);
  args.mints.forEach((mint, i) => {
    Buffer.from(new PublicKey(mint).toBytes()).copy(buf, 17 + i * 32);
  });
  buf.writeBigUInt64LE(args.quotedOut, 113);
  buf.writeBigUInt64LE(args.minOut, 121);
  buf.writeUInt32LE(jup.length, 129);
  Buffer.from(jup).copy(buf, 133);
  return buf;
}

export function lookupTablesFromBuild(build: JupBuild): AddressLookupTableAccount[] {
  return Object.entries(build.lookupTables).map(
    ([key, addresses]) =>
      new AddressLookupTableAccount({
        key: new PublicKey(key),
        state: {
          deactivationSlot: BigInt("18446744073709551615"),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          authority: PublicKey.default,
          addresses: addresses.map((addr) => new PublicKey(addr)),
        },
      }),
  );
}

export type AssembleInput = {
  owner: PublicKey;
  config: PublicKey;
  userConfig: PublicKey;
  vault: PublicKey;
  programId: PublicKey;
  build: JupBuild;
  runIndex: bigint;
  leg: number;
  mints: readonly string[];
  recentBlockhash: string;
  cuLimit: number;
  cuPriceMicroLamports?: number;
  createAta: boolean;
  outputMint: string;
};

export function assembleOwnerBuy(input: AssembleInput): VersionedTransaction {
  const cuPrice = input.cuPriceMicroLamports ?? DEFAULT_CU_PRICE;
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: input.cuLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }),
  ];
  if (input.createAta) {
    const mint = new PublicKey(input.outputMint);
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        input.owner,
        ataFor(input.owner, mint),
        input.owner,
        mint,
        tokenProgramIdForMint(mint),
        ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    );
  }
  const remaining = rewriteVaultSource(input.build, input.vault);
  const data = encodeOwnerBuyData({
    runIndex: input.runIndex,
    leg: input.leg,
    mints: input.mints,
    quotedOut: input.build.outAmount,
    minOut: input.build.otherAmountThreshold,
    jupData: input.build.data,
  });
  ixs.push(
    new TransactionInstruction({
      programId: input.programId,
      keys: [
        { pubkey: input.owner, isSigner: true, isWritable: true },
        { pubkey: input.config, isSigner: false, isWritable: false },
        { pubkey: input.userConfig, isSigner: false, isWritable: true },
        { pubkey: input.vault, isSigner: false, isWritable: true },
        ...remaining.map((acc) => ({
          pubkey: new PublicKey(acc.pubkey),
          isSigner: false,
          isWritable: acc.isWritable,
        })),
      ],
      data: Buffer.from(data),
    }),
  );
  const message = new TransactionMessage({
    payerKey: input.owner,
    recentBlockhash: input.recentBlockhash,
    instructions: ixs,
  }).compileToV0Message(lookupTablesFromBuild(input.build));
  return new VersionedTransaction(message);
}

export function txPacketBytes(tx: VersionedTransaction): number {
  return tx.serialize().length;
}

export type BuyPreviewLine = {
  name: string;
  mint: string;
  leg: number;
  usdc: number;
  uiTokens: number;
  minUiTokens: number;
  effectivePrice: number | null;
  usdPrice: number | null;
  feeText: string;
  networkFeeLamports: number;
  ataRentLamports: number;
};

export function buyPreviewLine(args: {
  mint: string;
  leg: number;
  usdcRaw: bigint;
  outAmount: bigint;
  minOut: bigint;
  multiplier: number;
  usdPrice: number | null;
  networkFeeLamports: number;
  ataRentLamports: number;
  locale?: "pl" | "en";
  decimals?: number;
}): BuyPreviewLine {
  const locale = args.locale ?? "pl";
  const decimals = args.decimals ?? PRESTOCK_DECIMALS;
  const multiplier = args.multiplier > 0 ? args.multiplier : 1;
  const uiTokens = uiTokensFromRaw(args.outAmount, multiplier, decimals);
  const minUiTokens = uiTokensFromRaw(args.minOut, multiplier, decimals);
  const usdc = Number(args.usdcRaw) / 10 ** USDC_DECIMALS;
  const effectivePrice = uiTokens > 0 ? usdc / uiTokens : null;
  return {
    name: nameForMint(args.mint) ?? args.mint,
    mint: args.mint,
    leg: args.leg,
    usdc,
    uiTokens,
    minUiTokens,
    effectivePrice: effectivePrice != null && Number.isFinite(effectivePrice) ? effectivePrice : null,
    usdPrice: args.usdPrice,
    feeText: locale === "en" ? FEE_DISCLOSURE_EN : FEE_DISCLOSURE_PL,
    networkFeeLamports: args.networkFeeLamports,
    ataRentLamports: args.ataRentLamports,
  };
}

export function previewHasFeeText(line: BuyPreviewLine, locale: "pl" | "en"): boolean {
  const needle = locale === "en" ? "1% fee on every transfer" : "1% opłaty przy każdym transferze";
  return line.feeText.includes(needle);
}
