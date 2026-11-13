/**
 * Build, simulate, sign, and send one manual run.
 * Each leg is a fresh /swap/v2/build. A quote older than 30s is built again
 * before the signature. Send goes to the configured RPC, never to Jupiter execute.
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
import { PRICE_UNAVAILABLE_EN, PRICE_UNAVAILABLE_PL } from "@/lib/disclosures";
import {
  DEFAULT_CU_PRICE,
  LEG_GAP_MS,
  MAX_BYTES_STEPS,
  PACKET_LIMIT,
  QUOTE_MAX_AGE_MS,
  assembleOwnerBuy,
  buyPreviewLine,
  jupBuildUrl,
  mapBuyError,
  parseJupBuild,
  planManualBuy,
  txPacketBytes,
  type BuyPreviewLine,
  type JupBuild,
  type RunSnap,
  OwnerBuyError,
} from "@/lib/owner-buy";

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
  build: JupBuild;
  builtAt: number;
  preview: BuyPreviewLine;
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
  networkFeeLamports?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  blockhash?: () => Promise<string>;
  simulate?: (
    tx: VersionedTransaction,
    config: { sigVerify: false; replaceRecentBlockhash: true },
  ) => Promise<SimResult>;
  signAll?: (txs: VersionedTransaction[]) => Promise<VersionedTransaction[]>;
  signOne?: (tx: VersionedTransaction) => Promise<VersionedTransaction>;
  send?: (raw: Uint8Array) => Promise<string>;
  confirm?: (signature: string) => Promise<{ err: unknown }>;
  onPreview?: (lines: BuyPreviewLine[]) => void;
  cuPriceMicroLamports?: number;
  quoteMaxAgeMs?: number;
  legGapMs?: number;
};

const PLACEHOLDER_CU = 200_000;

function unavailable(locale: "pl" | "en"): string {
  return locale === "en" ? PRICE_UNAVAILABLE_EN : PRICE_UNAVAILABLE_PL;
}

function isUnavailable(err: unknown): boolean {
  return err instanceof OwnerBuyError && err.code === "JupiterUnavailable";
}

async function readBuild(
  url: string,
  fetchImpl: typeof fetch,
  expect: { outputMint: string; amount: bigint },
): Promise<JupBuild> {
  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET" });
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  if (!response.ok) throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new OwnerBuyError("JupiterUnavailable", PRICE_UNAVAILABLE_PL);
  }
  return parseJupBuild(json, expect);
}

function ataOnlyTx(owner: PublicKey, mint: string, blockhash: string): VersionedTransaction {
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
  if (err instanceof Error && /Error Number:|SlippageExceeded|custom program error/.test(err.message)) {
    return mapBuyError(err, locale);
  }
  return mapBuyError(err, locale);
}

export async function runOwnerBuy(deps: OwnerBuyDeps): Promise<OwnerBuyResult> {
  const locale = deps.locale ?? "pl";
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const fetches: string[] = [];
  const empty = (message: string, blocked = false, preview: BuyPreviewLine[] = []): OwnerBuyResult => ({
    ok: false,
    blocked,
    message,
    outcomes: [],
    signatures: [],
    preview,
    fetches,
  });

  const plan = planManualBuy(deps.card, deps.requestedMints, Math.floor(now() / 1000));
  if (plan.kind === "blocked") {
    return {
      ...empty(locale === "en" ? plan.messageEn : plan.messagePl, true),
    };
  }
  if (plan.kind === "done" || plan.usdcRaw <= BigInt(0)) {
    return empty(locale === "en" ? "Nothing left to buy." : "Nie ma brakujących nóg.");
  }
  if (!deps.blockhash || !deps.simulate || !deps.send || (!deps.signAll && !deps.signOne)) {
    throw new OwnerBuyError("config", "Buy is not configured");
  }

  const quoteMaxAgeMs = deps.quoteMaxAgeMs ?? QUOTE_MAX_AGE_MS;
  const legGapMs = deps.legGapMs ?? LEG_GAP_MS;
  const taker = deps.userConfig.toBase58();
  const blockhash = deps.blockhash;
  const simulate = deps.simulate;

  const loadLeg = async (leg: number, mint: string): Promise<PreparedLeg> => {
    const destination = ataFor(deps.owner, mint).toBase58();
    const started = now();
    let chosen: { build: JupBuild; tx: VersionedTransaction; ataTx: VersionedTransaction | null } | null =
      null;
    for (const maxBytes of MAX_BYTES_STEPS) {
      const url = jupBuildUrl({
        outputMint: mint,
        amount: plan.usdcRaw,
        taker,
        destinationTokenAccount: destination,
        slippageBps: plan.slippageBps,
        maxBytes,
      });
      fetches.push(url);
      const build = await readBuild(url, fetchImpl, { outputMint: mint, amount: plan.usdcRaw });
      const hash = await blockhash();
      const missingAta = deps.ataExists?.[mint] === false;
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
      };
      let withAta: VersionedTransaction;
      try {
        withAta = assembleOwnerBuy({ ...base, createAta: missingAta });
        if (txPacketBytes(withAta) <= PACKET_LIMIT) {
          chosen = { build, tx: withAta, ataTx: null };
          break;
        }
      } catch {
        // A route that cannot be encoded is too big. Ask Jupiter for a shorter one.
      }
      if (missingAta) {
        try {
          const bare = assembleOwnerBuy({ ...base, createAta: false });
          const ataTx = ataOnlyTx(deps.owner, mint, hash);
          if (txPacketBytes(bare) <= PACKET_LIMIT && txPacketBytes(ataTx) <= PACKET_LIMIT) {
            chosen = { build, tx: bare, ataTx };
            break;
          }
        } catch {
          /* still too big */
        }
      }
    }
    if (!chosen) {
      throw new OwnerBuyError(
        "size",
        locale === "en" ? "The transaction is too large." : "Transakcja jest za duża.",
      );
    }
    const sim = await simulate(chosen.tx, { sigVerify: false, replaceRecentBlockhash: true });
    if (sim.err) {
      const text = [...(sim.logs ?? []), typeof sim.err === "string" ? sim.err : JSON.stringify(sim.err)].join("\n");
      throw Object.assign(new Error(text), { logs: sim.logs, err: sim.err });
    }
    const units = Math.max(1_000, Math.ceil((sim.units ?? PLACEHOLDER_CU) * 1.2));
    const fitted = assembleOwnerBuy({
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
      createAta: chosen.ataTx == null && deps.ataExists?.[mint] === false,
      outputMint: mint,
    });
    return {
      leg,
      mint,
      tx: fitted,
      ataTx: chosen.ataTx,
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
        ataRentLamports: deps.ataExists?.[mint] === false ? (deps.ataRentLamports ?? 0) : 0,
        locale,
      }),
    };
  };

  const prepared: PreparedLeg[] = [];
  const outcomes: LegOutcome[] = [];

  for (let i = 0; i < plan.legs.length; i++) {
    if (i > 0) await sleep(legGapMs);
    const leg = plan.legs[i];
    const mint = plan.mints[leg];
    try {
      prepared.push(await loadLeg(leg, mint));
    } catch (err) {
      if (isUnavailable(err)) return empty(unavailable(locale));
      outcomes.push({
        leg,
        mint,
        ok: false,
        signature: null,
        message: failureMessage(err, locale),
      });
    }
  }

  const fresh: PreparedLeg[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const row = prepared[i];
    if (now() - row.builtAt <= quoteMaxAgeMs) {
      fresh.push(row);
      continue;
    }
    if (i > 0) await sleep(legGapMs);
    try {
      fresh.push(await loadLeg(row.leg, row.mint));
    } catch (err) {
      if (isUnavailable(err)) return empty(unavailable(locale));
      outcomes.push({
        leg: row.leg,
        mint: row.mint,
        ok: false,
        signature: null,
        message: failureMessage(err, locale),
      });
    }
  }

  if (fresh.length === 0) {
    return {
      ok: false,
      blocked: false,
      message: outcomes[0]?.message ?? unavailable(locale),
      outcomes,
      signatures: [],
      preview: [],
      fetches,
    };
  }

  deps.onPreview?.(fresh.map((row) => row.preview));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const batch: VersionedTransaction[] = [];
  for (const row of fresh) {
    if (row.ataTx) batch.push(row.ataTx);
    batch.push(row.tx);
  }
  let signed: VersionedTransaction[];
  try {
    signed = deps.signAll ? await deps.signAll(batch) : await signSequential(batch, deps.signOne!);
  } catch (err) {
    return {
      ok: false,
      blocked: false,
      message: failureMessage(err, locale),
      outcomes,
      signatures: [],
      preview: fresh.map((row) => row.preview),
      fetches,
    };
  }

  const signatures: string[] = [];
  let cursor = 0;
  for (const row of fresh) {
    const txs = row.ataTx ? [signed[cursor], signed[cursor + 1]] : [signed[cursor]];
    cursor += txs.length;
    let legSig: string | null = null;
    let legErr: unknown = null;
    for (const tx of txs) {
      try {
        const signature = await deps.send!(tx.serialize());
        const confirmed = deps.confirm ? await deps.confirm(signature) : { err: null };
        if (confirmed.err) throw confirmed.err;
        signatures.push(signature);
        legSig = signature;
      } catch (err) {
        legErr = err;
        break;
      }
    }
    outcomes.push({
      leg: row.leg,
      mint: row.mint,
      ok: legErr == null,
      signature: legSig,
      message: legErr == null ? null : failureMessage(legErr, locale),
    });
  }

  return {
    ok: outcomes.length > 0 && outcomes.every((row) => row.ok),
    blocked: false,
    message: outcomes.find((row) => !row.ok)?.message ?? null,
    outcomes,
    signatures,
    preview: fresh.map((row) => row.preview),
    fetches,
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
