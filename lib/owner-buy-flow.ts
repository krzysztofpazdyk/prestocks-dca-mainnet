/**
 * Build and preview one manual run, then sign it in a second step.
 * Preview never calls the wallet. Sign refreshes a quote older than 30s
 * with a new Jupiter `/swap/v2/build` call, plus a new blockhash.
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
import { PROGRAM_CONFIG_DISC } from "@/lib/beta-limits";
import { PRICE_REF_RENT_LAMPORTS } from "@/lib/rent-quote";
import { PRICE_UNAVAILABLE_EN, PRICE_UNAVAILABLE_PL } from "@/lib/disclosures";
import { translate } from "@/lib/i18n";
import { RUN_STATUS_PARTIAL } from "@/lib/mainnet-card";
import {
  DEFAULT_CU_PRICE,
  LEG_GAP_MS,
  MAX_ACCOUNT_STEPS,
  MAX_TX_ACCOUNTS,
  PACKET_LIMIT,
  QUOTE_MAX_AGE_MS,
  assembleOwnerBuy,
  buyPreviewLine,
  hasTakerTokenAccount,
  indirectCustodyIssue,
  indirectExtrasRejected,
  jupBuildUrl,
  jupSharedAmmUnsupported,
  mapBuyError,
  parseJupBuild,
  planManualBuy,
  planManualRetry,
  quoteHasNoRoute,
  rewriteSwapAccounts,
  routeLayout,
  setupIsAtaOnly,
  skippedBuyPreview,
  transactionAccountCount,
  txPacketBytes,
  validateBuyRoute,
  type AccountView,
  type BuyPlan,
  type BuyPreviewLine,
  type JupAccount,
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
  /**
   * Read-only account bodies for an indirect route. One call is one batched read.
   * A missing or failed lookup rejects the indirect route before signing.
   */
  loadAccounts?: (addresses: readonly string[]) => Promise<readonly AccountView[]>;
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

const KEEPER_ACCOUNT_OFFSET = 40;

type QuotedBuy = {
  build: JupBuild;
  direct: boolean;
  shared: boolean;
  mints: string[];
  accounts: JupAccount[];
};

/** Keeper pubkey from ProgramConfig. Discriminator, then authority, then keeper. */
export function keeperFromProgramConfig(data: Uint8Array | null | undefined): PublicKey | null {
  if (!data || data.length < KEEPER_ACCOUNT_OFFSET + 32) return null;
  for (let i = 0; i < PROGRAM_CONFIG_DISC.length; i++) {
    if (data[i] !== PROGRAM_CONFIG_DISC[i]) return null;
  }
  try {
    return new PublicKey(data.subarray(KEEPER_ACCOUNT_OFFSET, KEEPER_ACCOUNT_OFFSET + 32));
  } catch {
    return null;
  }
}

function rpcDown(locale: "pl" | "en"): OwnerBuyError {
  return new OwnerBuyError("rpc", translate(locale, "tx.err.rpcDown", { detail: "" }));
}

/**
 * One `GET /swap/v2/build`. A connected route from USDC to the bought mint
 * is accepted, direct or indirect, with at most 3 hops. An indirect route is
 * checked before anything is signed. setupInstructions are not executed.
 */
async function readSwapBuild(args: {
  url: string;
  fetchImpl: typeof fetch;
  expect: { outputMint: string; amount: bigint };
  locale: "pl" | "en";
  vault: PublicKey;
  destination: PublicKey;
  useShared: boolean;
}): Promise<QuotedBuy> {
  let response: Response;
  try {
    response = await args.fetchImpl(args.url, { method: "GET" });
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  const body = await readJson(response);
  const plan = body && typeof body === "object" ? (body as { routePlan?: unknown }).routePlan : undefined;
  if (!response.ok) {
    if (args.useShared && jupSharedAmmUnsupported(response.status, body)) {
      throw new OwnerBuyError("simple_amm", "Simple AMMs are not supported with shared accounts");
    }
    if (quoteHasNoRoute(body)) throw noDirect(args.locale);
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  if (quoteHasNoRoute(body) || !Array.isArray(plan) || plan.length === 0) throw noDirect(args.locale);
  const build = parseJupBuild(body, args.expect);
  const route = validateBuyRoute(plan, args.expect.outputMint);
  if (!route.ok) {
    if (route.reason === "mint") throw new OwnerBuyError("mint", "Unexpected output mint");
    throw new OwnerBuyError("route", "Unsupported swap instruction");
  }
  if (!route.direct) {
    const setup = body && typeof body === "object" ? (body as { setupInstructions?: unknown }).setupInstructions : undefined;
    if (!setupIsAtaOnly(setup)) throw noDirect(args.locale);
    if (indirectExtrasRejected(body)) throw new OwnerBuyError("route", "Unsupported swap instruction");
  }
  return {
    build,
    direct: route.direct,
    shared: routeLayout(build.data).shared,
    mints: route.mints,
    accounts: rewriteSwapAccounts(build, args.vault, args.destination),
  };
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
function packetFits(tx: VersionedTransaction, limitAccounts: boolean): boolean {
  try {
    if (txPacketBytes(tx) > PACKET_LIMIT) return false;
  } catch {
    return false;
  }
  if (limitAccounts && transactionAccountCount(tx) > MAX_TX_ACCOUNTS) return false;
  return true;
}

async function assertIndirectCustody(
  deps: OwnerBuyDeps,
  quoted: QuotedBuy,
  destination: PublicKey,
  locale: "pl" | "en",
): Promise<void> {
  if (!deps.loadAccounts) throw rpcDown(locale);
  const writable: string[] = [];
  const seen = new Set<string>();
  for (const row of quoted.accounts) {
    if (!row.isWritable) continue;
    let id: string;
    try {
      id = new PublicKey(row.pubkey).toBase58();
    } catch {
      throw rpcDown(locale);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    writable.push(id);
  }
  const config = deps.config.toBase58();
  const keys = seen.has(config) ? writable : [config, ...writable];
  let fetched: readonly AccountView[];
  try {
    fetched = await deps.loadAccounts(keys);
  } catch {
    throw rpcDown(locale);
  }
  if (!Array.isArray(fetched) || fetched.length !== keys.length) throw rpcDown(locale);
  const infos = new Map<string, AccountView>();
  keys.forEach((key, index) => infos.set(key, fetched[index] ?? null));
  const keeper = keeperFromProgramConfig(infos.get(config)?.data);
  if (!keeper) throw rpcDown(locale);
  const issue = indirectCustodyIssue({
    accounts: quoted.accounts,
    shared: quoted.shared,
    mints: quoted.mints,
    protectedOwners: [
      deps.owner.toBase58(),
      deps.userConfig.toBase58(),
      deps.vault.toBase58(),
      keeper.toBase58(),
    ],
    permitted: [deps.vault.toBase58(), destination.toBase58()],
    infos,
  });
  if (issue !== "ok") throw noDirect(locale);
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
    const destinationKey = ataFor(deps.owner, mint);
    const destination = destinationKey.toBase58();
    const started = now();
    const missingAta = opts?.forceAtaExists ? false : deps.ataExists?.[mint] === false;
    const taker = deps.userConfig.toBase58();
    let preserveShared = false;
    let chosen: ChosenLeg | null = null;
    const requestRoute = async (maxAccounts: number, useShared: boolean): Promise<{ quoted: QuotedBuy; useShared: boolean }> => {
      const url = jupBuildUrl({
        outputMint: mint,
        amount: plan.usdcRaw,
        slippageBps: plan.slippageBps,
        maxAccounts,
        taker,
        destinationTokenAccount: destination,
        useSharedAccounts: useShared ? true : undefined,
      });
      fetches.push(url);
      const quoted = await readSwapBuild({
        url,
        fetchImpl: callJup,
        expect: { outputMint: mint, amount: plan.usdcRaw },
        locale,
        vault: deps.vault,
        destination: destinationKey,
        useShared,
      });
      if (quoted.direct) {
        // Size retries pass useShared through. The first direct buy does not.
        if (useShared && hasTakerTokenAccount(quoted.accounts, taker, quoted.mints)) throw noDirect(locale);
        return { quoted, useShared };
      }
      if (hasTakerTokenAccount(quoted.accounts, taker, quoted.mints)) {
        if (useShared) throw noDirect(locale);
        const altUrl = jupBuildUrl({
          outputMint: mint,
          amount: plan.usdcRaw,
          slippageBps: plan.slippageBps,
          maxAccounts,
          taker,
          destinationTokenAccount: destination,
          useSharedAccounts: true,
        });
        fetches.push(altUrl);
        const alternative = await readSwapBuild({
          url: altUrl,
          fetchImpl: callJup,
          expect: { outputMint: mint, amount: plan.usdcRaw },
          locale,
          vault: deps.vault,
          destination: destinationKey,
          useShared: true,
        });
        if (hasTakerTokenAccount(alternative.accounts, taker, alternative.mints)) {
          throw noDirect(locale);
        }
        if (!alternative.direct) await assertIndirectCustody(deps, alternative, destinationKey, locale);
        return { quoted: alternative, useShared: true };
      }
      await assertIndirectCustody(deps, quoted, destinationKey, locale);
      return { quoted, useShared };
    };
    for (const maxAccounts of MAX_ACCOUNT_STEPS) {
      let quoted: QuotedBuy;
      try {
        const loaded = await requestRoute(maxAccounts, preserveShared);
        quoted = loaded.quoted;
        if (loaded.useShared) preserveShared = true;
      } catch (err) {
        if (err instanceof OwnerBuyError && err.code === "simple_amm") {
          preserveShared = true;
          continue;
        }
        throw err;
      }
      const build = await withLookupTables(quoted.build, deps);
      const hash = await blockhash();
      const limitAccounts = !quoted.direct;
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
          if (packetFits(bare, limitAccounts)) {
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
      if (withAta && packetFits(withAta, limitAccounts)) {
        chosen = { build, tx: withAta, ataTx: null, ataFirst: false };
        break;
      }
      try {
        const bare = assembleOwnerBuy({ ...base, createAta: false });
        const ataTx = ataOnlyTx(deps.owner, mint, hash);
        if (packetFits(bare, limitAccounts) && packetFits(ataTx, false)) {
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
