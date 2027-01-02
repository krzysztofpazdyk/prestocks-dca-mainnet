/**
 * Owner-signed manual buy. The wallet is the only signer and the fee payer.
 * Quote and min_out come only from one live Jupiter `GET /swap/v2/build`.
 * noir does not compute min_out and does not build a route.
 * A response whose transactionVersion is not 0 is rejected.
 */

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { mintListPda } from "@/lib/mint-list";
import { PREDCA_MAINNET_PROGRAM } from "@/lib/program-ids";
import { priceRefPda } from "@/lib/price-ref";
import { ataFor, tokenProgramIdForMint } from "@/lib/ata";
import {
  FEE_DISCLOSURE_EN,
  FEE_DISCLOSURE_PL,
  PARTIAL_RUN_EN,
  PARTIAL_RUN_PL,
  PRICE_UNAVAILABLE_EN,
  PRICE_UNAVAILABLE_PL,
} from "@/lib/disclosures";
import {
  RUN_STATUS_COMPLETE,
  RUN_STATUS_OPEN,
  RUN_STATUS_PARTIAL,
} from "@/lib/mainnet-card";
import { uiTokensFromRaw } from "@/lib/scaled-ui";
import { translate } from "@/lib/i18n";
import {
  PRESTOCK_DECIMALS,
  USDC_DECIMALS,
  USDC_MAINNET_MINT,
  nameForMint,
} from "@/lib/universe";

export const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export { PREDCA_MAINNET_PROGRAM };
/** One Jupiter Swap V2 build. Directness is checked on `routePlan`, not by a query flag. */
export const JUP_BUILD_URL = "https://api.jup.ag/swap/v2/build";

/** sha256("global:owner_buy_leg")[0..8] */
export const OWNER_BUY_LEG_DISC = Uint8Array.from([234, 12, 39, 232, 198, 114, 66, 194]);

const DISC_ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]);
const DISC_SHARED_ACCOUNTS_ROUTE_V2 = Uint8Array.from([209, 152, 83, 147, 124, 254, 216, 233]);
const DISC_ROUTE = Uint8Array.from([229, 23, 203, 151, 122, 227, 173, 42]);
const DISC_SHARED_ACCOUNTS_ROUTE = Uint8Array.from([193, 32, 155, 51, 65, 214, 156, 129]);

export const MAX_BYTES_STEPS = [850, 750, 650] as const;
/** Account cap for the V2 build. A smaller cap is only a size retry. */
export const MAX_ACCOUNT_STEPS = [40, 32, 24] as const;
export const PACKET_LIMIT = 1232;
/** Static keys plus accounts loaded from lookup tables. Indirect routes only. */
export const MAX_TX_ACCOUNTS = 64;
export const QUOTE_MAX_AGE_MS = 30_000;
export const LEG_GAP_MS = 2_000;
export const DEFAULT_SLIPPAGE_BPS = 50;
export const DEFAULT_CU_PRICE = 1_000;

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

export type BuyPlan = {
  kind: "open" | "continue";
  runIndex: bigint;
  legs: number[];
  mints: string[];
  usdcRaw: bigint;
  slippageBps: number;
  /** True only when this new run replaces an open one. */
  supersedes: boolean;
};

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
 * "Kup" always opens a new run. No run on the card uses index 0.
 * Any existing run uses run_index + 1. An open run is replaced.
 * Age of the run is not an input.
 */
export function planManualBuy(
  card: RunSnap | null,
  requestedMints: readonly string[],
  legRaw?: bigint,
): BuyPlan {
  const mints = [...requestedMints];
  if (mints.length !== 3 || new Set(mints).size !== 3) {
    throw new OwnerBuyError("mints", "Need three different tokens");
  }
  const slippageBps = quoteSlippageBps(card?.maxSlippageBps ?? 0);
  const usdcRaw =
    legRaw != null ? (legRaw > BigInt(0) ? legRaw : BigInt(0)) : legUsdcRaw(card?.weeklyBudget ?? BigInt(0));
  const base = {
    kind: "open" as const,
    legs: [0, 1, 2],
    mints,
    usdcRaw,
    slippageBps,
  };
  if (!card || !card.hasRun) {
    return { ...base, runIndex: BigInt(0), supersedes: false };
  }
  return {
    ...base,
    runIndex: card.runIndex + BigInt(1),
    supersedes: card.runStatus === RUN_STATUS_OPEN,
  };
}

/**
 * Same run_index, missing legs only. Open manual run. No age check.
 * This is the only path that repeats one failed leg.
 */
export function planManualRetry(card: RunSnap | null, legRaw?: bigint): BuyPlan | null {
  if (!card || !card.hasRun || card.runStatus !== RUN_STATUS_OPEN) return null;
  if (card.runOrigin !== ORIGIN_MANUAL || card.runMints.length !== 3) return null;
  const legs = missingLegs(card.legsDone);
  if (legs.length === 0) return null;
  return {
    kind: "continue",
    runIndex: card.runIndex,
    legs,
    mints: [...card.runMints],
    usdcRaw:
      legRaw != null ? (legRaw > BigInt(0) ? legRaw : BigInt(0)) : legUsdcRaw(card.weeklyBudget),
    slippageBps: quoteSlippageBps(card.maxSlippageBps),
    supersedes: false,
  };
}

export function progressLabel(card: RunSnap, locale: "pl" | "en" = "pl"): string | null {
  if (!card.hasRun || card.runStatus === RUN_STATUS_COMPLETE) return null;
  if (card.runStatus === RUN_STATUS_PARTIAL) {
    return locale === "en" ? PARTIAL_RUN_EN : PARTIAL_RUN_PL;
  }
  const done = [0, 1, 2].filter((leg) => (card.legsDone & (1 << leg)) !== 0).length;
  if (card.runStatus === RUN_STATUS_OPEN && done > 0 && done < 3) {
    return locale === "en" ? `${done}/3 tokens bought` : `${done}/3 tokenów kupione`;
  }
  return null;
}

const PROGRAM_ID_RE = "([1-9A-HJ-NP-Za-km-z]{32,44})";
const INVOKE_RE = new RegExp(`^Program\\s+${PROGRAM_ID_RE}\\s+invoke\\s+\\[(\\d+)\\]`);
const SUCCESS_RE = new RegExp(`^Program\\s+${PROGRAM_ID_RE}\\s+success\\b`);
const FAILED_RE = new RegExp(
  `^Program\\s+${PROGRAM_ID_RE}\\s+failed(?::\\s*custom program error:\\s*0x([0-9a-fA-F]+))?`,
);
const ANCHOR_NUM_RE = /Error Number:\s*(\d+)/;
const ANCHOR_NAME_RE = /Error Code:\s*([A-Za-z0-9_]+)/;
const WALLET_REJECT_RE =
  /user rejected|rejected the request|user denied|user cancel(?:ed|led)|sign_rejected|signature rejected|podpis odrzucony|transakcja odrzucona w portfelu/i;

type LogFrame = { id: string; anchor: { code: number; name: string | null } | null };
type LogFailure = { id: string; code: number | null; name: string | null };

function popProgram(stack: LogFrame[], id: string): void {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].id === id) {
      stack.length = i;
      return;
    }
  }
}

/**
 * Walk `invoke` / `success` / `failed`. An AnchorError line belongs to the
 * program on top of the stack. The first AnchorError is the deepest emitter.
 * Later `Program … failed` lines with the same code are callers propagating it.
 */
export function walkProgramLogs(lines: readonly string[]): {
  failures: LogFailure[];
  firstAnchor: LogFailure | null;
  sawFrame: boolean;
} {
  const stack: LogFrame[] = [];
  const failures: LogFailure[] = [];
  let firstAnchor: LogFailure | null = null;
  let sawFrame = false;
  for (const raw of lines) {
    const line = String(raw).trim();
    let matched = line.match(INVOKE_RE);
    if (matched) {
      sawFrame = true;
      const depth = Number(matched[2]);
      while (stack.length >= depth) stack.pop();
      stack.push({ id: matched[1], anchor: null });
      continue;
    }
    matched = line.match(SUCCESS_RE);
    if (matched) {
      sawFrame = true;
      popProgram(stack, matched[1]);
      continue;
    }
    matched = line.match(FAILED_RE);
    if (matched) {
      sawFrame = true;
      const id = matched[1];
      const hex = matched[2] ? Number.parseInt(matched[2], 16) : null;
      const frame = [...stack].reverse().find((row) => row.id === id) ?? null;
      failures.push({
        id,
        code: frame?.anchor?.code ?? hex,
        name: frame?.anchor?.name ?? null,
      });
      popProgram(stack, id);
      continue;
    }
    if (/AnchorError/i.test(line) && ANCHOR_NUM_RE.test(line)) {
      const code = Number(line.match(ANCHOR_NUM_RE)?.[1]);
      const nameMatch = line.match(ANCHOR_NAME_RE);
      const top = stack[stack.length - 1];
      if (!top || !Number.isInteger(code)) continue;
      if (!top.anchor) top.anchor = { code, name: nameMatch ? nameMatch[1] : null };
      if (!firstAnchor) firstAnchor = { id: top.id, code, name: nameMatch ? nameMatch[1] : null };
    }
  }
  return { failures, firstAnchor, sawFrame };
}

export type BuyFailureKind =
  | { kind: "ours"; code: number }
  | { kind: "jupiter_slippage" }
  | { kind: "jupiter_route" }
  | { kind: "wallet" }
  | { kind: "rpc" }
  | { kind: "no_direct_route" }
  | { kind: "price" }
  | { kind: "message"; text: string }
  | { kind: "unknown" };

function errorText(err: unknown): string {
  if (err instanceof Error) return `${err.message}\n${JSON.stringify(err)}`;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? "";
  } catch {
    return String(err ?? "");
  }
}

function logLinesOf(err: unknown, text: string): string[] {
  if (err && typeof err === "object" && Array.isArray((err as { logs?: unknown }).logs)) {
    const logs = (err as { logs: unknown[] }).logs.map((line) => String(line));
    if (logs.length > 0) return logs;
  }
  return text.split(/\r?\n/);
}

function anchorCodeFromText(text: string): number | null {
  const named = text.match(/Error Number:\s*(\d+)/);
  if (named) return Number(named[1]);
  const hex = text.match(/custom program error:\s*0x([0-9a-fA-F]+)/);
  if (hex) return Number.parseInt(hex[1], 16);
  return null;
}

function attributeFailure(
  id: string,
  code: number | null,
  name: string | null,
  ourId: string,
): BuyFailureKind {
  if (id !== ourId) {
    if (id === JUPITER_V6 && (code === 6001 || name === "SlippageToleranceExceeded")) {
      return { kind: "jupiter_slippage" };
    }
    return { kind: "jupiter_route" };
  }
  if (code == null) return { kind: "unknown" };
  return { kind: "ours", code };
}

/** The program that emits the error owns the code. Jupiter 6001 is slippage, not our ZeroAmount. */
export function classifyBuyFailure(err: unknown, programId = PREDCA_MAINNET_PROGRAM): BuyFailureKind {
  if (err instanceof OwnerBuyError) {
    if (err.code === "no_direct_route") return { kind: "no_direct_route" };
    if (err.code === "JupiterUnavailable" || err.code === "jupiter" || err.code === "program" || err.code === "route" || err.code === "mint" || err.code === "amount") {
      return { kind: "price" };
    }
    if (err.code === "rpc") return { kind: "rpc" };
    return { kind: "message", text: err.message };
  }
  const text = errorText(err);
  if (WALLET_REJECT_RE.test(text)) return { kind: "wallet" };
  const named = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
  if (named === "no_direct_route") return { kind: "no_direct_route" };
  const ourId =
    err && typeof err === "object" && typeof (err as { programId?: unknown }).programId === "string"
      ? (err as { programId: string }).programId
      : programId;
  const lines = logLinesOf(err, text);
  const walked = walkProgramLogs(lines);
  if (walked.firstAnchor) return attributeFailure(walked.firstAnchor.id, walked.firstAnchor.code, walked.firstAnchor.name, ourId);
  if (walked.failures.length > 0) {
    const first = walked.failures[0];
    return attributeFailure(first.id, first.code, first.name, ourId);
  }
  if (!walked.sawFrame) {
    const blob = lines.concat(text).join("\n");
    if (blob.includes(ourId) && !blob.includes(JUPITER_V6)) {
      const code = anchorCodeFromText(blob);
      if (code != null) return { kind: "ours", code };
    }
    if (/JupiterUnavailable|Cena niedostępna|Price unavailable/.test(blob)) return { kind: "price" };
    return { kind: "rpc" };
  }
  if (/JupiterUnavailable|Cena niedostępna|Price unavailable/.test(text)) return { kind: "price" };
  return { kind: "rpc" };
}

function rpcMessage(locale: "pl" | "en"): string {
  return translate(locale, "tx.err.rpcDown", { detail: "" });
}

function ourProgramMessage(code: number, locale: "pl" | "en"): string {
  const key = `mainnet.buy.${code}`;
  const text = translate(locale, key);
  return text === key ? translate(locale, "mainnet.purchaseUnknown") : text;
}

export function mapBuyError(err: unknown, locale: "pl" | "en" = "pl"): string {
  const kind = classifyBuyFailure(err);
  if (kind.kind === "ours") return ourProgramMessage(kind.code, locale);
  if (kind.kind === "jupiter_slippage") return translate(locale, "mainnet.jupiterSlippage");
  if (kind.kind === "jupiter_route") return translate(locale, "mainnet.jupiterRoute");
  if (kind.kind === "no_direct_route") return translate(locale, "mainnet.noDirectRoute");
  if (kind.kind === "wallet") return translate(locale, "tx.err.walletRejected");
  if (kind.kind === "price") return locale === "en" ? PRICE_UNAVAILABLE_EN : PRICE_UNAVAILABLE_PL;
  if (kind.kind === "message") return kind.text;
  if (kind.kind === "rpc") return rpcMessage(locale);
  return translate(locale, "mainnet.purchaseUnknown");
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
  /** Present when the response did not inline the table contents. */
  lookupTableAddresses: string[];
};

function discEquals(data: Uint8Array, disc: Uint8Array): boolean {
  if (data.length < disc.length) return false;
  for (let i = 0; i < disc.length; i++) if (data[i] !== disc[i]) return false;
  return true;
}

const ROUTE_LAYOUTS: { disc: Uint8Array; source: number; destination: number; shared: boolean }[] = [
  { disc: DISC_ROUTE_V2, source: 1, destination: 2, shared: false },
  { disc: DISC_SHARED_ACCOUNTS_ROUTE_V2, source: 2, destination: 5, shared: true },
  { disc: DISC_ROUTE, source: 2, destination: 3, shared: false },
  { disc: DISC_SHARED_ACCOUNTS_ROUTE, source: 3, destination: 6, shared: false },
];

export function routeLayout(data: Uint8Array): { source: number; destination: number; shared: boolean } {
  for (const row of ROUTE_LAYOUTS) {
    if (discEquals(data, row.disc)) return { source: row.source, destination: row.destination, shared: row.shared };
  }
  throw new OwnerBuyError("route", "Unsupported swap instruction");
}

export function sourceIndexForSwap(data: Uint8Array): number {
  return routeLayout(data).source;
}

function mintEquals(value: unknown, mint: string): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value === mint) return true;
  try {
    return new PublicKey(value).equals(new PublicKey(mint));
  } catch {
    return false;
  }
}

/**
 * A manual buy accepts a connected route from USDC to the bought mint.
 * Direct, split, and indirect routes pass. Hops are the longest path, so
 * parallel pools of one pair count as one hop. More than 3 hops is rejected.
 */
export const MAX_BUY_HOPS = 3;

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const TOKEN_ACCOUNT_LEN = 165;
const ATA_PROGRAM = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58();
const TOKEN_PROGRAM = TOKEN_PROGRAM_ID.toBase58();
const TOKEN_2022_PROGRAM = TOKEN_2022_PROGRAM_ID.toBase58();

export type BuyRoute =
  | { ok: true; direct: boolean; hops: number; mints: string[] }
  | { ok: false; reason: "bad_jupiter_ix" | "mint" };

export type AccountView = { owner: string; data: Uint8Array } | null;

function canonicalAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    return new PublicKey(value).toBase58();
  } catch {
    return null;
  }
}

function linkMint(map: Map<string, Set<string>>, from: string, to: string): void {
  let set = map.get(from);
  if (!set) {
    set = new Set();
    map.set(from, set);
  }
  set.add(to);
}

/** Connected USDC → bought mint, at most 3 hops. A wrong final mint is `mint`. */
export function validateBuyRoute(routePlan: unknown, outputMint: string): BuyRoute {
  const target = canonicalAddress(outputMint);
  const usdc = canonicalAddress(USDC_MAINNET_MINT);
  if (!target || !usdc || !Array.isArray(routePlan) || routePlan.length === 0) {
    return { ok: false, reason: "bad_jupiter_ix" };
  }
  const edges: { from: string; to: string }[] = [];
  const next = new Map<string, Set<string>>();
  const prev = new Map<string, Set<string>>();
  for (const step of routePlan) {
    const info = step && typeof step === "object" ? (step as { swapInfo?: unknown }).swapInfo : undefined;
    const row = info && typeof info === "object" ? (info as Record<string, unknown>) : null;
    const from = row ? canonicalAddress(row.inputMint) : null;
    const to = row ? canonicalAddress(row.outputMint) : null;
    if (!from || !to || from === to || from === target) return { ok: false, reason: "bad_jupiter_ix" };
    edges.push({ from, to });
    linkMint(next, from, to);
    linkMint(prev, to, from);
  }
  const color = new Map<string, number>();
  const cyclic = (node: string): boolean => {
    const state = color.get(node) ?? 0;
    if (state === 1) return true;
    if (state === 2) return false;
    color.set(node, 1);
    for (const hop of next.get(node) ?? []) {
      if (cyclic(hop)) return true;
    }
    color.set(node, 2);
    return false;
  };
  for (const node of next.keys()) {
    if (cyclic(node)) return { ok: false, reason: "bad_jupiter_ix" };
  }
  const sinks = new Set<string>();
  for (const edge of edges) {
    if ((next.get(edge.to)?.size ?? 0) === 0) sinks.add(edge.to);
  }
  if (sinks.size !== 1 || !sinks.has(target)) return { ok: false, reason: "mint" };
  const fromUsdc = new Set<string>();
  const forward = [usdc];
  while (forward.length > 0) {
    const node = forward.pop();
    if (!node || fromUsdc.has(node)) continue;
    fromUsdc.add(node);
    for (const hop of next.get(node) ?? []) forward.push(hop);
  }
  const toTarget = new Set<string>([target]);
  const back = [target];
  while (back.length > 0) {
    const node = back.pop();
    if (!node) continue;
    for (const src of prev.get(node) ?? []) {
      if (toTarget.has(src)) continue;
      toTarget.add(src);
      back.push(src);
    }
  }
  if (!fromUsdc.has(target)) return { ok: false, reason: "bad_jupiter_ix" };
  for (const edge of edges) {
    if (!fromUsdc.has(edge.from) || !toTarget.has(edge.to)) return { ok: false, reason: "bad_jupiter_ix" };
  }
  const memo = new Map<string, number>();
  const longest = (node: string): number => {
    if (node === target) return 0;
    const seen = memo.get(node);
    if (seen != null) return seen;
    let best = -1;
    memo.set(node, -1);
    for (const hop of next.get(node) ?? []) {
      const tail = longest(hop);
      if (tail >= 0) best = Math.max(best, tail + 1);
    }
    memo.set(node, best);
    return best;
  };
  const hops = longest(usdc);
  if (!Number.isInteger(hops) || hops < 1 || hops > MAX_BUY_HOPS) return { ok: false, reason: "bad_jupiter_ix" };
  const direct = edges.every((edge) => edge.from === usdc && edge.to === target);
  return { ok: true, direct, hops, mints: routeMintsOf(routePlan, outputMint) };
}

/** True when every step is USDC → the target mint. Several pools of that pair still count. */
export function routePlanIsDirect(routePlan: unknown, outputMint: string): boolean {
  if (!Array.isArray(routePlan) || routePlan.length === 0) return false;
  for (const step of routePlan) {
    if (!step || typeof step !== "object") return false;
    const info = (step as { swapInfo?: unknown }).swapInfo;
    const row = (info && typeof info === "object" ? info : step) as Record<string, unknown>;
    if (!mintEquals(row.inputMint, USDC_MAINNET_MINT)) return false;
    if (!mintEquals(row.outputMint, outputMint)) return false;
  }
  return true;
}

export function routeMintsOf(routePlan: unknown, outputMint: string): string[] {
  const set = new Set<string>();
  const add = (value: unknown) => {
    const id = canonicalAddress(value);
    if (id) set.add(id);
  };
  add(USDC_MAINNET_MINT);
  add(WSOL_MINT);
  add(USDT_MINT);
  add(outputMint);
  if (Array.isArray(routePlan)) {
    for (const step of routePlan) {
      const info = step && typeof step === "object" ? (step as { swapInfo?: unknown }).swapInfo : undefined;
      if (!info || typeof info !== "object") continue;
      const row = info as Record<string, unknown>;
      add(row.inputMint);
      add(row.outputMint);
    }
  }
  return [...set];
}

export function derivedAtaSet(owners: readonly string[], mints: readonly string[]): Set<string> {
  const out = new Set<string>();
  const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
  for (const owner of owners) {
    const ownerKey = canonicalAddress(owner);
    if (!ownerKey) continue;
    for (const mint of mints) {
      const mintKey = canonicalAddress(mint);
      if (!mintKey) continue;
      for (const program of programs) {
        out.add(
          getAssociatedTokenAddressSync(
            new PublicKey(mintKey),
            new PublicKey(ownerKey),
            true,
            program,
            ASSOCIATED_TOKEN_PROGRAM_ID,
          ).toBase58(),
        );
      }
    }
  }
  return out;
}

/** After substitution, a taker ATA for a route mint is still the taker's account. */
export function hasTakerTokenAccount(
  accounts: readonly { pubkey: string }[],
  taker: string,
  mints: readonly string[],
): boolean {
  const forbidden = derivedAtaSet([taker], mints);
  return accounts.some((row) => {
    const id = canonicalAddress(row.pubkey);
    return id != null && forbidden.has(id);
  });
}

/** Every setup instruction must be the associated-token program. Null means none. */
export function setupIsAtaOnly(list: unknown): boolean {
  if (list == null) return true;
  if (!Array.isArray(list)) return false;
  return list.every((ix) => {
    if (!ix || typeof ix !== "object") return false;
    return canonicalAddress((ix as { programId?: unknown }).programId) === ATA_PROGRAM;
  });
}

/** Indirect builds must not carry cleanup, tips, or other instructions. */
export function indirectExtrasRejected(body: unknown): boolean {
  if (!body || typeof body !== "object") return true;
  const row = body as Record<string, unknown>;
  const other = row.otherInstructions;
  if (other != null && (!Array.isArray(other) || other.length > 0)) return true;
  if (row.cleanupInstruction != null) return true;
  if (row.tipInstruction != null) return true;
  return false;
}

export function jupSharedAmmUnsupported(status: number, body: unknown): boolean {
  if (status !== 400 || !body || typeof body !== "object") return false;
  const row = body as Record<string, unknown>;
  const blob = `${row.error ?? ""} ${row.message ?? ""}`;
  return /simple amms are not supported with shared accounts/i.test(blob);
}

function readU32LE(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24);
}

function tokenControl(data: Uint8Array): { authority: string | null; delegate: string | null; closeAuthority: string | null } | null {
  if (data.length < TOKEN_ACCOUNT_LEN) return null;
  if (data.length > TOKEN_ACCOUNT_LEN && data[TOKEN_ACCOUNT_LEN] !== 2) return null;
  let authority: string | null;
  try {
    authority = new PublicKey(data.subarray(32, 64)).toBase58();
  } catch {
    return null;
  }
  let delegate: string | null = null;
  if (readU32LE(data, 72) === 1) {
    try {
      delegate = new PublicKey(data.subarray(76, 108)).toBase58();
    } catch {
      return null;
    }
  }
  let closeAuthority: string | null = null;
  if (readU32LE(data, 129) === 1) {
    try {
      closeAuthority = new PublicKey(data.subarray(133, 165)).toBase58();
    } catch {
      return null;
    }
  }
  return { authority, delegate, closeAuthority };
}

function nonTokenAccount(pubkey: string, mints: Set<string>, sharedAuthority: string | null): boolean {
  if (
    pubkey === SystemProgram.programId.toBase58() ||
    pubkey === TOKEN_PROGRAM ||
    pubkey === TOKEN_2022_PROGRAM ||
    pubkey === ATA_PROGRAM ||
    pubkey === JUPITER_V6 ||
    pubkey === ComputeBudgetProgram.programId.toBase58() ||
    pubkey === sharedAuthority
  ) {
    return true;
  }
  if (mints.has(pubkey)) return true;
  return pubkey.startsWith("Sysvar");
}

/**
 * Indirect balances may stay only in Jupiter or DEX accounts.
 * The vault USDC source and the owner ATA of the bought mint are the exceptions.
 */
export function indirectCustodyIssue(args: {
  accounts: readonly JupAccount[];
  shared: boolean;
  mints: readonly string[];
  protectedOwners: readonly string[];
  permitted: readonly string[];
  infos: ReadonlyMap<string, AccountView>;
}): "ok" | "no_direct_route" {
  const protectedSet = new Set(
    args.protectedOwners.map((id) => canonicalAddress(id)).filter((id): id is string => id != null),
  );
  const permitted = new Set(
    args.permitted.map((id) => canonicalAddress(id)).filter((id): id is string => id != null),
  );
  const forbidden = derivedAtaSet([...protectedSet], args.mints);
  for (const id of permitted) forbidden.delete(id);
  for (const row of args.accounts) {
    const pubkey = canonicalAddress(row.pubkey);
    if (pubkey && forbidden.has(pubkey)) return "no_direct_route";
  }
  const mintSet = new Set(args.mints.map((mint) => canonicalAddress(mint)).filter((id): id is string => id != null));
  const sharedAuthority = args.shared && args.accounts[0] ? canonicalAddress(args.accounts[0].pubkey) : null;
  for (const row of args.accounts) {
    if (!row.isWritable) continue;
    const pubkey = canonicalAddress(row.pubkey);
    if (!pubkey || permitted.has(pubkey)) continue;
    const info = args.infos.get(pubkey) ?? null;
    if (args.shared && !info && !nonTokenAccount(pubkey, mintSet, sharedAuthority)) return "no_direct_route";
    if (!info) continue;
    const program = canonicalAddress(info.owner);
    if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) continue;
    const control = tokenControl(info.data);
    if (!control) continue;
    const controllers = [control.authority, control.delegate, control.closeAuthority].filter(
      (id): id is string => id != null,
    );
    if (controllers.some((id) => protectedSet.has(id))) return "no_direct_route";
  }
  return "ok";
}

export function quoteHasNoRoute(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const row = body as Record<string, unknown>;
  if (Array.isArray(row.routePlan) && row.routePlan.length === 0) return true;
  const blob = `${row.error ?? ""} ${row.message ?? ""} ${row.errorCode ?? ""}`;
  return /no routes found|could_not_find_any_route|NO_ROUTES_FOUND/i.test(blob);
}

function asBigint(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

/**
 * One `GET /swap/v2/build`. No `onlyDirectRoutes`, platform fee, or API key.
 * `taker` is the user-config PDA. `destinationTokenAccount` is the owner ATA.
 */
export function jupBuildUrl(args: {
  inputMint?: string;
  outputMint: string;
  amount: bigint;
  slippageBps: number;
  maxAccounts: number;
  taker: string;
  destinationTokenAccount: string;
  /** Set only on the shared-account alternative. The first request omits it. */
  useSharedAccounts?: boolean;
}): string {
  const q = new URLSearchParams({
    inputMint: args.inputMint ?? USDC_MAINNET_MINT,
    outputMint: args.outputMint,
    amount: args.amount.toString(),
    slippageBps: String(args.slippageBps),
    maxAccounts: String(args.maxAccounts),
    taker: args.taker,
    destinationTokenAccount: args.destinationTokenAccount,
    wrapAndUnwrapSol: "false",
    transactionVersion: "0",
    dynamicSwap: "false",
  });
  if (args.useSharedAccounts === true) q.set("useSharedAccounts", "true");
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
  const version = body.transactionVersion;
  if (version !== 0 && version !== "0") {
    throw new OwnerBuyError("jupiter", PRICE_UNAVAILABLE_PL);
  }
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
  const lookupTableAddresses = Array.isArray(body.addressLookupTableAddresses)
    ? body.addressLookupTableAddresses.map((item) => String(item))
    : [];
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
    lookupTableAddresses,
  };
}

/**
 * Replace every copy of the taker source (USDC ATA) with the vault ATA and
 * every copy of the taker destination with the owner Token-2022 ATA.
 * Position and pubkey both count. Writable stays as Jupiter set it, except a
 * replaced token account is writable. Signer flags are cleared.
 */
export function rewriteSwapAccounts(build: JupBuild, vault: PublicKey, destination: PublicKey): JupAccount[] {
  const layout = routeLayout(build.data);
  const sourceRow = build.accounts[layout.source];
  const destRow = build.accounts[layout.destination];
  if (!sourceRow || !destRow) throw new OwnerBuyError("route", "Swap source missing");
  const vaultKey = vault.toBase58();
  const destKey = destination.toBase58();
  const originalSource = new PublicKey(sourceRow.pubkey).toBase58();
  const originalDest = new PublicKey(destRow.pubkey).toBase58();
  const normalized = build.accounts.map((row) => {
    let pubkey = row.pubkey;
    try {
      pubkey = new PublicKey(row.pubkey).toBase58();
    } catch {
      pubkey = row.pubkey;
    }
    if (pubkey === originalSource) {
      return { pubkey: vaultKey, isSigner: false, isWritable: true };
    }
    if (originalDest !== destKey && pubkey === originalDest) {
      return { pubkey: destKey, isSigner: false, isWritable: true };
    }
    return { pubkey, isSigner: false, isWritable: row.isWritable };
  });
  normalized[layout.source] = { pubkey: vaultKey, isSigner: false, isWritable: true };
  normalized[layout.destination] = { pubkey: destKey, isSigner: false, isWritable: true };
  return normalized;
}

/**
 * Borsh layout of owner_buy_leg: run_index, leg, mints, amount, quoted_out,
 * min_out, jup_data. `amount` is USDC base units for this leg.
 */
export function encodeOwnerBuyData(args: {
  runIndex: bigint;
  leg: number;
  mints: readonly string[];
  amount: bigint;
  quotedOut: bigint;
  minOut: bigint;
  jupData: Uint8Array;
}): Uint8Array {
  const jup = args.jupData;
  const buf = Buffer.alloc(8 + 8 + 1 + 96 + 8 + 8 + 8 + 4 + jup.length);
  Buffer.from(OWNER_BUY_LEG_DISC).copy(buf, 0);
  buf.writeBigUInt64LE(args.runIndex, 8);
  buf.writeUInt8(args.leg, 16);
  args.mints.forEach((mint, i) => {
    Buffer.from(new PublicKey(mint).toBytes()).copy(buf, 17 + i * 32);
  });
  buf.writeBigUInt64LE(args.amount, 113);
  buf.writeBigUInt64LE(args.quotedOut, 121);
  buf.writeBigUInt64LE(args.minOut, 129);
  buf.writeUInt32LE(jup.length, 137);
  Buffer.from(jup).copy(buf, 141);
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
  /** USDC base units for this leg. Defaults to the quote's inAmount. */
  amount?: bigint;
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
  const destination = ataFor(input.owner, new PublicKey(input.outputMint));
  const remaining = rewriteSwapAccounts(input.build, input.vault, destination);
  const routeIn = input.build.inAmount;
  const amount = input.amount ?? routeIn;
  if (amount == null || amount <= BigInt(0)) {
    throw new OwnerBuyError("amount", "Unexpected amount");
  }
  if (routeIn != null && routeIn !== amount) {
    throw new OwnerBuyError("amount", "Unexpected amount");
  }
  const data = encodeOwnerBuyData({
    runIndex: input.runIndex,
    leg: input.leg,
    mints: input.mints,
    amount,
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
        { pubkey: mintListPda(input.programId), isSigner: false, isWritable: false },
        {
          pubkey: priceRefPda(input.owner, new PublicKey(input.mints[input.leg]), input.programId)[0],
          isSigner: false,
          isWritable: true,
        },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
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

/** Static account keys plus every account loaded from a lookup table. */
export function transactionAccountCount(tx: VersionedTransaction): number {
  const message = tx.message;
  let loaded = 0;
  for (const lookup of message.addressTableLookups) {
    loaded += lookup.writableIndexes.length + lookup.readonlyIndexes.length;
  }
  return message.staticAccountKeys.length + loaded;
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
  priceRefRentLamports?: number;
  skipped?: boolean;
  skipReason?: string | null;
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
  priceRefRentLamports?: number;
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
    priceRefRentLamports: args.priceRefRentLamports ?? 0,
    skipped: false,
    skipReason: null,
  };
}

export function skippedBuyPreview(mint: string, leg: number, reason: string): BuyPreviewLine {
  return {
    name: nameForMint(mint) ?? mint,
    mint,
    leg,
    usdc: 0,
    uiTokens: 0,
    minUiTokens: 0,
    effectivePrice: null,
    usdPrice: null,
    feeText: reason,
    networkFeeLamports: 0,
    ataRentLamports: 0,
    skipped: true,
    skipReason: reason,
  };
}

export function previewHasFeeText(line: BuyPreviewLine, locale: "pl" | "en"): boolean {
  const needle = locale === "en" ? "1% fee on every transfer" : "1% opłaty przy każdym transferze";
  return line.feeText.includes(needle);
}
