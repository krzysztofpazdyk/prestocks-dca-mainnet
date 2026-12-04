/**
 * Build and preview one manual run, then sign it in a second step.
 * Preview never calls the wallet. Sign refreshes a quote older than 30s
 * with a new Metis V1 quote and swap-instructions call, plus a new blockhash.
 * Send goes to the configured RPC, never to Jupiter execute.
 * Jupiter setup instructions are never added to the transaction.
 */

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import {
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { ataFor, tokenProgramIdForMint } from "@/lib/ata";
import { PRICE_REF_RENT_LAMPORTS } from "@/lib/rent-quote";
import { PRICE_UNAVAILABLE_EN, PRICE_UNAVAILABLE_PL } from "@/lib/disclosures";
import { translate } from "@/lib/i18n";
import { RUN_STATUS_PARTIAL } from "@/lib/mainnet-card";
import {
  DEFAULT_CU_PRICE,
  JUP_IX_URL,
  LEG_GAP_MS,
  MAX_ACCOUNT_STEPS,
  PACKET_LIMIT,
  QUOTE_MAX_AGE_MS,
  assembleOwnerBuy,
  buyPreviewLine,
  jupQuoteUrl,
  jupSwapIxBody,
  mapBuyError,
  mergeQuoteAndSwap,
  parseJupBuild,
  planManualBuy,
  planManualRetry,
  quoteHasNoRoute,
  routePlanIsDirect,
  skippedBuyPreview,
  txPacketBytes,
  type BuyPlan,
  type BuyPreviewLine,
  type JupBuild,
  type RunSnap,
  OwnerBuyError,
} from "@/lib/owner-buy";
import { ORIGIN_AUTO } from "@/lib/user-config";

export type SimResult = {
  err: unknown;
  units: number | null;
  logs?: string[];
};

export type PreparedLeg = {
  leg: number;
  mint: string;
  tx: VersionedTransaction;
  ataTx: VersionedTransaction | null;
  /** True when CreateIdempotent must land before the buy leg is simulated. */
  ataFirst: boolean;
  build: JupBuild;
  builtAt: number;
  preview: BuyPreviewLine;
};

export type BuyPreviewInfo = {
  supersedes: boolean;
  manualIsNewTrio: boolean;
};

export type PreparedOwnerBuy = {
  legs: PreparedLeg[];
  locale: "pl" | "en";
  runIndex: bigint;
  mints: string[];
  usdcRaw: bigint;
  slippageBps: number;
  supersedes: boolean;
  manualIsNewTrio: boolean;
};

export type LegOutcome = {
  leg: number;
  mint: string;
  ok: boolean;
  signature: string | null;
  message: string | null;
};

export type OwnerBuyResult = {
  ok: boolean;
  blocked: boolean;
  message: string | null;
  outcomes: LegOutcome[];
  signatures: string[];
  preview: BuyPreviewLine[];
  fetches: string[];
  prepared: PreparedOwnerBuy | null;
};

export type OwnerBuyDeps = {
  owner: PublicKey;
  config: PublicKey;
  userConfig: PublicKey;
  vault: PublicKey;
  programId: PublicKey;
  card: RunSnap | null;
  requestedMints: readonly string[];
  locale?: "pl" | "en";
  multipliers?: Record<string, number>;
  usdPrices?: Record<string, number | null>;
  ataExists?: Record<string, boolean>;
  ataRentLamports?: number;
  /** False when the price-reference account is missing. Omitted keeps the old preview. */
  priceRefExists?: Record<string, boolean>;
  networkFeeLamports?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  /** Read lookup-table contents when Jupiter did not inline them. No transaction. */
  loadLookupTables?: (addresses: string[]) => Promise<Record<string, string[]>>;
  blockhash?: () => Promise<string>;
  simulate?: (
    tx: VersionedTransaction,
    config: { sigVerify: false; replaceRecentBlockhash: true },
  ) => Promise<SimResult>;
  signAll?: (txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>;
  signOne?: (tx: VersionedTransaction) => Promise<VersionedTransaction>;
  send?: (raw: Uint8Array) => Promise<string>;
  confirm?: (signature: string) => Promise<{ err: unknown }>;
  /** `buy` opens a new run. `retry` continues the open manual run. */
  mode?: "buy" | "retry";
  /**
   * USDC base units for each leg. Independent of the weekly budget.
   * Omitted keeps the older budget/3 plan so existing callers stay valid.
   */
  manualLegRaw?: bigint;
  onPreview?: (lines: BuyPreviewLine[], info?: BuyPreviewInfo) => void;
  cuPriceMicroLamports?: number;
  quoteMaxAgeMs?: number;
  legGapMs?: number;
};

const PLACEHOLDER_CU = 200_000;
const SIM = { sigVerify: false as const, replaceRecentBlockhash: true as const };

function unavailable(locale: "pl" | "en"): string {
  return locale === "en" ? PRICE_UNAVAILABLE_EN : PRICE_UNAVAILABLE_PL;
}

function isUnavailable(err: unknown): boolean {
  return err instanceof OwnerBuyError && err.code === "JupiterUnavailable";
}

function noDirect(locale: "pl" | "en"): OwnerBuyError {
  return new OwnerBuyError("no_direct_route", translate(locale, "mainnet.noDirectRoute"));
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
}

/**
 * Quote, then swap-instructions. A hop that is not USDC → the target mint
 * is refused before any instruction is built. setupInstructions stay in the
 * JSON and are not returned.
 */
async function readDirectBuild(
  args: {
    url: string;
    fetchImpl: typeof fetch;
    expect: { outputMint: string; amount: bigint };
    userPublicKey: string;
    destinationTokenAccount: string;
    locale: "pl" | "en";
    onIxUrl: (url: string) => void;
  },
): Promise<JupBuild> {
  let response: Response;
  try {
    response = await args.fetchImpl(args.url, { method: "GET" });
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  const quote = await readJson(response);
  const plan = quote && typeof quote === "object" ? (quote as { routePlan?: unknown }).routePlan : undefined;
  if (!response.ok) {
    if (quoteHasNoRoute(quote)) throw noDirect(args.locale);
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  if (!routePlanIsDirect(plan, args.expect.outputMint)) throw noDirect(args.locale);
  args.onIxUrl(JUP_IX_URL);
  let ixResponse: Response;
  try {
    ixResponse = await args.fetchImpl(JUP_IX_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(
        jupSwapIxBody({
          quoteResponse: quote,
          userPublicKey: args.userPublicKey,
          destinationTokenAccount: args.destinationTokenAccount,
        }),
      ),
    });
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  if (!ixResponse.ok) throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  const ix = await readJson(ixResponse);
  return parseJupBuild(mergeQuoteAndSwap(quote, ix), args.expect);
}

export function ataOnlyTx(owner: PublicKey, mint: string, blockhash: string): VersionedTransaction {
  const mintKey = new PublicKey(mint);
  const ix = createAssociatedTokenAccountIdempotentInstruction(
    owner,
    ataFor(owner, mintKey),
    owner,
    mintKey,
    tokenProgramIdForMint(mintKey),
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  const message = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: blockhash,
    instructions: [ix],
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

function failureMessage(err: unknown, locale: "pl" | "en"): string {
  return mapBuyError(err, locale);
}

type OpenPlan = BuyPlan;

type ChosenLeg = {
  build: JupBuild;
  tx: VersionedTransaction;
  ataTx: VersionedTransaction | null;
  ataFirst: boolean;
};

function previewInfo(card: RunSnap | null, plan: BuyPlan): BuyPreviewInfo {
  return {
    supersedes: plan.supersedes,
    manualIsNewTrio:
      plan.kind === "open" &&
      card?.hasRun === true &&
      card.runStatus === RUN_STATUS_PARTIAL &&
      card.runOrigin === ORIGIN_AUTO,
  };
}

function sessionOf(
  plan: OpenPlan,
  legs: PreparedLeg[],
  locale: "pl" | "en",
  info: BuyPreviewInfo,
): PreparedOwnerBuy {
  return {
    legs,
    locale,
    runIndex: plan.runIndex,
    mints: plan.mints,
    usdcRaw: plan.usdcRaw,
    slippageBps: plan.slippageBps,
    supersedes: info.supersedes,
    manualIsNewTrio: info.manualIsNewTrio,
  };
}

/**
 * Quote, assemble, and show the preview. Does not sign and does not send.
 * A missing ATA that does not fit beside the buy is not simulated alone.
 */
export async function previewOwnerBuy(deps: OwnerBuyDeps): Promise<OwnerBuyResult> {
  const locale = deps.locale ?? "pl";
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const fetches: string[] = [];
  const empty = (message: string, blocked = false, preview: BuyPreviewLine[] = []): OwnerBuyResult => ({
    ok: false,
    blocked,
    message,
    outcomes: [],
    signatures: [],
    preview,
    fetches,
    prepared: null,
  });

  const plan =
    (deps.mode ?? "buy") === "retry"
      ? planManualRetry(deps.card, deps.manualLegRaw)
      : planManualBuy(deps.card, deps.requestedMints, deps.manualLegRaw);
  if (!plan) {
    return empty(
      locale === "en" ? "There is no open purchase to finish." : "Nie ma otwartego zakupu do dokończenia.",
    );
  }
  if (plan.usdcRaw <= BigInt(0)) {
    return empty(locale === "en" ? "Nothing left to buy." : "Nie ma brakujących nóg.");
  }
  const info = previewInfo(deps.card, plan);
  if (!deps.blockhash || !deps.simulate) {
    throw new OwnerBuyError("config", "Buy is not configured");
  }

  const loadLeg = makeLoader(deps, plan, fetches, locale, now);
  const prepared: PreparedLeg[] = [];
  const outcomes: LegOutcome[] = [];
  const skipped: BuyPreviewLine[] = [];
  const legGapMs = deps.legGapMs ?? LEG_GAP_MS;

  for (let i = 0; i < plan.legs.length; i++) {
    if (i > 0) await sleep(legGapMs);
    const leg = plan.legs[i];
    const mint = plan.mints[leg];
    try {
      prepared.push(await loadLeg(leg, mint));
    } catch (err) {
      if (isUnavailable(err)) return empty(unavailable(locale));
      const message = failureMessage(err, locale);
      outcomes.push({
        leg,
        mint,
        ok: false,
        signature: null,
        message,
      });
      if (err instanceof OwnerBuyError && err.code === "no_direct_route") {
        skipped.push(skippedBuyPreview(mint, leg, message));
      }
    }
  }

  const lines = orderedPreview(prepared, skipped);
  if (prepared.length === 0) {
    if (lines.length > 0) deps.onPreview?.(lines, info);
    return {
      ok: false,
      blocked: false,
      message: outcomes[0]?.message ?? unavailable(locale),
      outcomes,
      signatures: [],
      preview: lines,
      fetches,
      prepared: null,
    };
  }

  deps.onPreview?.(lines, info);
  return {
    ok: outcomes.length === 0,
    blocked: false,
    message: outcomes[0]?.message ?? null,
    outcomes,
    signatures: [],
    preview: lines,
    fetches,
    prepared: sessionOf(plan, prepared, locale, info),
  };
}

/**
 * Sign a preview. A quote older than 30s is built again first.
 * A separate ATA is confirmed before the buy leg is built and simulated.
 */
export async function signPreparedOwnerBuy(
  deps: OwnerBuyDeps,
  prepared: PreparedOwnerBuy,
): Promise<OwnerBuyResult> {
  const locale = prepared.locale;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const fetches: string[] = [];
  const fail = (message: string, outcomes: LegOutcome[], preview: BuyPreviewLine[]): OwnerBuyResult => ({
    ok: false,
    blocked: false,
    message,
    outcomes,
    signatures: [],
    preview,
    fetches,
    prepared,
  });
  if (!deps.blockhash || !deps.simulate || !deps.send || (!deps.signAll && !deps.signOne)) {
    throw new OwnerBuyError("config", "Buy is not configured");
  }
  if (prepared.legs.length === 0) {
    return fail(locale === "en" ? "Nothing left to buy." : "Nie ma brakujących nóg.", [], []);
  }

  const plan: OpenPlan = {
    kind: "continue",
    runIndex: prepared.runIndex,
    legs: prepared.legs.map((row) => row.leg),
    mints: prepared.mints,
    usdcRaw: prepared.usdcRaw,
    slippageBps: prepared.slippageBps,
    supersedes: prepared.supersedes,
  };
  const info: BuyPreviewInfo = {
    supersedes: prepared.supersedes,
    manualIsNewTrio: prepared.manualIsNewTrio,
  };
  const loadLeg = makeLoader(deps, plan, fetches, locale, now);
  const quoteMaxAgeMs = deps.quoteMaxAgeMs ?? QUOTE_MAX_AGE_MS;
  const legGapMs = deps.legGapMs ?? LEG_GAP_MS;
  const outcomes: LegOutcome[] = [];
  const signatures: string[] = [];
  const ready: PreparedLeg[] = [];

  for (let i = 0; i < prepared.legs.length; i++) {
    const row = prepared.legs[i];
    if (row.ataFirst) {
      try {
        const ataSig = await submitAta(deps, row.mint);
        signatures.push(ataSig);
        if (i > 0) await sleep(legGapMs);
        const rebuilt = await loadLeg(row.leg, row.mint, { forceAtaExists: true });
        ready.push(rebuilt);
      } catch (err) {
        if (isUnavailable(err)) return fail(unavailable(locale), outcomes, prepared.legs.map((item) => item.preview));
        outcomes.push({
          leg: row.leg,
          mint: row.mint,
          ok: false,
          signature: null,
          message: failureMessage(err, locale),
        });
      }
      continue;
    }
    if (now() - row.builtAt <= quoteMaxAgeMs) {
      ready.push(row);
      continue;
    }
    if (i > 0) await sleep(legGapMs);
    try {
      ready.push(await loadLeg(row.leg, row.mint));
    } catch (err) {
      if (isUnavailable(err)) return fail(unavailable(locale), outcomes, prepared.legs.map((item) => item.preview));
      outcomes.push({
        leg: row.leg,
        mint: row.mint,
        ok: false,
        signature: null,
        message: failureMessage(err, locale),
      });
    }
  }

  if (ready.length === 0) {
    return {
      ok: false,
      blocked: false,
      message: outcomes[0]?.message ?? unavailable(locale),
      outcomes,
      signatures,
      preview: [],
      fetches,
      prepared,
    };
  }

  const lines = ready.map((row) => row.preview);
  deps.onPreview?.(lines, info);
  let signed: VersionedTransaction[];
  try {
    signed = await signTxs(ready.map((row) => row.tx), deps);
  } catch (err) {
    return {
      ok: false,
      blocked: false,
      message: failureMessage(err, locale),
      outcomes,
      signatures,
      preview: lines,
      fetches,
      prepared,
    };
  }

  for (let i = 0; i < ready.length; i++) {
    const row = ready[i];
    const tx = signed[i];
    try {
      const signature = await deps.send!(tx.serialize());
      const confirmed = deps.confirm ? await deps.confirm(signature) : { err: null };
      if (confirmed.err) throw confirmed.err;
      signatures.push(signature);
      outcomes.push({ leg: row.leg, mint: row.mint, ok: true, signature, message: null });
    } catch (err) {
      outcomes.push({
        leg: row.leg,
        mint: row.mint,
        ok: false,
        signature: null,
        message: failureMessage(err, locale),
      });
    }
  }

  return {
    ok: outcomes.length > 0 && outcomes.every((row) => row.ok),
    blocked: false,
    message: outcomes.find((row) => !row.ok)?.message ?? null,
    outcomes,
    signatures,
    preview: lines,
    fetches,
    prepared,
  };
}

async function submitAta(deps: OwnerBuyDeps, mint: string): Promise<string> {
  const hash = await deps.blockhash!();
  const ataTx = ataOnlyTx(deps.owner, mint, hash);
  const [signed] = await signTxs([ataTx], deps);
  const signature = await deps.send!(signed.serialize());
  const confirmed = deps.confirm ? await deps.confirm(signature) : { err: null };
  if (confirmed.err) throw confirmed.err;
  return signature;
}

async function signTxs(txs: VersionedTransaction[], deps: OwnerBuyDeps): Promise<VersionedTransaction[]> {
  if (deps.signAll) return deps.signAll(txs);
  return signSequential(txs, deps.signOne!);
}

function orderedPreview(prepared: PreparedLeg[], skipped: BuyPreviewLine[]): BuyPreviewLine[] {
  return [...prepared.map((row) => row.preview), ...skipped].sort((a, b) => a.leg - b.leg);
}

/** A message that cannot be serialized is over the packet limit, not an RPC failure. */
function packetFits(tx: VersionedTransaction): boolean {
  try {
    return txPacketBytes(tx) <= PACKET_LIMIT;
  } catch {
    return false;
  }
}

async function withLookupTables(build: JupBuild, deps: OwnerBuyDeps): Promise<JupBuild> {
  if (Object.keys(build.lookupTables).length > 0 || build.lookupTableAddresses.length === 0) return build;
  if (!deps.loadLookupTables) return build;
  try {
    const loaded = await deps.loadLookupTables(build.lookupTableAddresses);
    return { ...build, lookupTables: { ...build.lookupTables, ...loaded } };
  } catch {
    throw new OwnerBuyError("rpc", translate("pl", "tx.err.rpcDown", { detail: "" }));
  }
}

function makeLoader(
  deps: OwnerBuyDeps,
  plan: OpenPlan,
  fetches: string[],
  locale: "pl" | "en",
  now: () => number,
) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pace = deps.fetchImpl == null;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastCall = 0;
  async function callJup(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (pace) {
      const wait = lastCall + (deps.legGapMs ?? LEG_GAP_MS) - now();
      if (wait > 0) await sleep(wait);
      lastCall = now();
    }
    return fetchImpl(input, init);
  }
  const blockhash = deps.blockhash!;
  const simulate = deps.simulate!;
  return async function loadLeg(
    leg: number,
    mint: string,
    opts?: { forceAtaExists?: boolean },
  ): Promise<PreparedLeg> {
    const destination = ataFor(deps.owner, mint).toBase58();
    const started = now();
    const missingAta = opts?.forceAtaExists ? false : deps.ataExists?.[mint] === false;
    const taker = deps.userConfig.toBase58();
    let chosen: ChosenLeg | null = null;
    for (const maxAccounts of MAX_ACCOUNT_STEPS) {
      const url = jupQuoteUrl({
        outputMint: mint,
        amount: plan.usdcRaw,
        slippageBps: plan.slippageBps,
        maxAccounts,
      });
      fetches.push(url);
      const quoted = await readDirectBuild({
        url,
        fetchImpl: callJup,
        expect: { outputMint: mint, amount: plan.usdcRaw },
        userPublicKey: taker,
        destinationTokenAccount: destination,
        locale,
        onIxUrl: (ixUrl) => fetches.push(ixUrl),
      });
      const build = await withLookupTables(quoted, deps);
      const hash = await blockhash();
      const base = {
        owner: deps.owner,
        config: deps.config,
        userConfig: deps.userConfig,
        vault: deps.vault,
        programId: deps.programId,
        build,
        runIndex: plan.runIndex,
        leg,
        mints: plan.mints,
        recentBlockhash: hash,
        cuLimit: PLACEHOLDER_CU,
        cuPriceMicroLamports: deps.cuPriceMicroLamports ?? DEFAULT_CU_PRICE,
        outputMint: mint,
        amount: plan.usdcRaw,
      };
      if (!missingAta) {
        try {
          const bare = assembleOwnerBuy({ ...base, createAta: false });
          if (packetFits(bare)) {
            chosen = { build, tx: bare, ataTx: null, ataFirst: false };
            break;
          }
        } catch {
          /* ask Jupiter for a shorter route */
        }
        continue;
      }
      let withAta: VersionedTransaction | null = null;
      try {
        withAta = assembleOwnerBuy({ ...base, createAta: true });
      } catch {
        withAta = null;
      }
      if (withAta && packetFits(withAta)) {
        chosen = { build, tx: withAta, ataTx: null, ataFirst: false };
        break;
      }
      try {
        const bare = assembleOwnerBuy({ ...base, createAta: false });
        const ataTx = ataOnlyTx(deps.owner, mint, hash);
        if (packetFits(bare) && packetFits(ataTx)) {
          // Do not simulate the buy until the ATA exists. The bare packet is not sent.
          chosen = { build, tx: bare, ataTx, ataFirst: true };
          break;
        }
      } catch {
        /* still too big */
      }
    }
    if (!chosen) {
      throw new OwnerBuyError(
        "size",
        locale === "en" ? "The transaction is too large." : "Transakcja jest za duża.",
      );
    }
    let tx = chosen.tx;
    if (!chosen.ataFirst) {
      const sim = await simulate(tx, SIM);
      if (sim.err) {
        const logs = sim.logs ?? [];
        const text = [...logs, typeof sim.err === "string" ? sim.err : JSON.stringify(sim.err)].join("\n");
        throw Object.assign(new Error(text), {
          logs,
          err: sim.err,
          programId: deps.programId.toBase58(),
        });
      }
      const units = Math.max(1_000, Math.ceil((sim.units ?? PLACEHOLDER_CU) * 1.2));
      tx = assembleOwnerBuy({
        owner: deps.owner,
        config: deps.config,
        userConfig: deps.userConfig,
        vault: deps.vault,
        programId: deps.programId,
        build: chosen.build,
        runIndex: plan.runIndex,
        leg,
        mints: plan.mints,
        recentBlockhash: chosen.tx.message.recentBlockhash,
        cuLimit: units,
        cuPriceMicroLamports: deps.cuPriceMicroLamports ?? DEFAULT_CU_PRICE,
        createAta: missingAta,
        outputMint: mint,
        amount: plan.usdcRaw,
      });
    }
    return {
      leg,
      mint,
      tx,
      ataTx: chosen.ataTx,
      ataFirst: chosen.ataFirst,
      build: chosen.build,
      builtAt: started,
      preview: buyPreviewLine({
        mint,
        leg,
        usdcRaw: plan.usdcRaw,
        outAmount: chosen.build.outAmount,
        minOut: chosen.build.otherAmountThreshold,
        multiplier: deps.multipliers?.[mint] ?? 1,
        usdPrice: deps.usdPrices?.[mint] ?? null,
        networkFeeLamports: deps.networkFeeLamports ?? 5_000,
        ataRentLamports: missingAta ? (deps.ataRentLamports ?? 0) : 0,
        priceRefRentLamports:
          deps.priceRefExists?.[mint] === false ? PRICE_REF_RENT_LAMPORTS : 0,
        locale,
      }),
    };
  };
}

async function signSequential(
  txs: VersionedTransaction[],
  signOne: (tx: VersionedTransaction) => Promise<VersionedTransaction>,
): Promise<VersionedTransaction[]> {
  const out: VersionedTransaction[] = [];
  for (const tx of txs) out.push(await signOne(tx));
  return out;
}
