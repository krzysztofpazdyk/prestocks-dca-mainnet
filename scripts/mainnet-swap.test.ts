/**
 * Mainnet manual buy. Offline. Fetch and RPC are mocked.
 * No devnet or mainnet transaction is sent.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ataFor } from "../lib/ata";
import {
  bootCluster,
  mainnetConfigIssue,
  productionLocalRpcError,
  rpcUrlIssue,
} from "../lib/cluster";
import { FEE_DISCLOSURE_EN, FEE_DISCLOSURE_PL, RISK_DISCLOSURE_EN, RISK_DISCLOSURE_PL } from "../lib/disclosures";
import { decodeUserConfig } from "../lib/user-config";
import { USER_CONFIG_DISC } from "../lib/user-config";
import { executedBuyPriceUsd, f64ToBits } from "../lib/mainnet-card";
import {
  JUPITER_V6,
  OWNER_BUY_LEG_DISC,
  assembleOwnerBuy,
  buyPreviewLine,
  jupBuildUrl,
  mapBuyError,
  missingLegs,
  parseJupBuild,
  planManualBuy,
  planManualRetry,
  previewHasFeeText,
  progressLabel,
  quoteSlippageBps,
  txPacketBytes,
  type RunSnap,
} from "../lib/owner-buy";
import { previewOwnerBuy, signPreparedOwnerBuy } from "../lib/owner-buy-flow";
import { privyRpcEndpoints, privySolanaChain } from "../lib/privy-chain";
import { onboardingRent, SPL_ATA_SPACE, TOKEN_2022_ATA_SPACE, USER_CONFIG_SPACE, VAULT_USDC_SPACE } from "../lib/rent-quote";
import { readRiskAck, riskAckKey, writeRiskAck } from "../lib/risk-ack";
import { fetchJupPrices } from "../lib/jup-prices";
import { TOKEN_2022_PROGRAM_ID_STR, USDC_MAINNET_MINT, tokenProgramForMint } from "../lib/universe";

import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]);
const ANTH = SAMPLE_BY_NAME.Anthropic;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const OPENAI = SAMPLE_BY_NAME.OpenAI;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function swapData(bytes = 24): string {
  const data = Buffer.alloc(bytes);
  Buffer.from(ROUTE_V2).copy(data, 0);
  return data.toString("base64");
}

function accounts(count: number, source: PublicKey): { pubkey: string; isSigner: boolean; isWritable: boolean }[] {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      pubkey: i === 1 ? source.toBase58() : Keypair.generate().publicKey.toBase58(),
      isSigner: i === 0,
      isWritable: i < 4,
    });
  }
  return rows;
}

function buildBody(args: {
  source: PublicKey;
  outAmount: string;
  minOut: string;
  outputMint: string;
  amount: string;
  count?: number;
  routePlan?: unknown;
}): unknown {
  return {
    inputMint: USDC_MAINNET_MINT,
    outputMint: args.outputMint,
    inAmount: args.amount,
    outAmount: args.outAmount,
    otherAmountThreshold: args.minOut,
    routePlan: args.routePlan ?? [
      { swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint: args.outputMint }, percent: 100 },
    ],
    swapInstruction: {
      programId: JUPITER_V6,
      accounts: accounts(args.count ?? 12, args.source),
      data: swapData(),
    },
    setupInstructions: [{ programId: "setup-should-not-land" }],
    cleanupInstruction: { programId: "cleanup-should-not-land" },
    addressesByLookupTableAddress: {},
    transactionVersion: 0,
  };
}

function mintFromJupCall(input: RequestInfo | URL): { url: string; mint: string; quote: URL | null } {
  const url = String(input);
  const quote = new URL(url);
  return { url, mint: quote.searchParams.get("outputMint") ?? ANTH, quote };
}

function keysOf(tx: VersionedTransaction) {
  const message = tx.message;
  assert.equal(message.version, 0);
  return message.staticAccountKeys;
}

test("owner_buy_leg discriminator matches the global seed", () => {
  const disc = createHash("sha256").update("global:owner_buy_leg").digest().subarray(0, 8);
  assert.deepEqual(Uint8Array.from(disc), OWNER_BUY_LEG_DISC);
});

test("mainnet config refuses a non-Helius RPC, a missing id, and local RPC in production", () => {
  const main = {
    NEXT_PUBLIC_CLUSTER: "mainnet",
    NEXT_PUBLIC_PREDCA_PROGRAM_ID: "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF",
    NEXT_PUBLIC_RPC_URL: "https://placeholder.helius-rpc.com",
  };
  assert.equal(mainnetConfigIssue(main), null);
  assert.equal(rpcUrlIssue("http://example.helius-rpc.com", main), "rpc-not-https");
  assert.equal(rpcUrlIssue("https://api.mainnet-beta.solana.com", main), "rpc-not-helius");
  assert.equal(mainnetConfigIssue({ NEXT_PUBLIC_CLUSTER: "mainnet" }), "missing-program-id");
  assert.equal(
    mainnetConfigIssue({ NEXT_PUBLIC_CLUSTER: "mainnet", NEXT_PUBLIC_PREDCA_PROGRAM_ID: "id" }),
    "missing-rpc",
  );
  assert.equal(
    productionLocalRpcError({ NODE_ENV: "production", NEXT_PUBLIC_ALLOW_LOCAL_RPC: "1" }),
    "local-rpc-in-production",
  );
  assert.equal(mainnetConfigIssue({}), null);
  const calls: string[] = [];
  const blocked = bootCluster(
    { NEXT_PUBLIC_CLUSTER: "mainnet" },
    (async (input) => {
      calls.push(String(input));
      return jsonResponse({});
    }) as typeof fetch,
  );
  assert.equal(blocked.ok, false);
  assert.equal(calls.length, 0);
});

test("privy chain follows the cluster and does not default to mainnet", () => {
  assert.equal(privySolanaChain({}), "solana:devnet");
  assert.equal(privySolanaChain({ NEXT_PUBLIC_CLUSTER: "devnet" }), "solana:devnet");
  const dev = privyRpcEndpoints({});
  assert.equal(dev?.http, "https://api.devnet.solana.com");
  const main = {
    NEXT_PUBLIC_CLUSTER: "mainnet",
    NEXT_PUBLIC_RPC_URL: "https://placeholder.helius-rpc.com",
  };
  assert.equal(privySolanaChain(main), "solana:mainnet");
  assert.equal(privyRpcEndpoints(main)?.http, "https://placeholder.helius-rpc.com");
  assert.equal(privyRpcEndpoints(main)?.ws, "wss://placeholder.helius-rpc.com");
  assert.equal(privyRpcEndpoints({ NEXT_PUBLIC_CLUSTER: "mainnet", NEXT_PUBLIC_RPC_URL: "https://api.devnet.solana.com" }), null);
});

test("mainnet PreStocks ATAs use Token-2022 and USDC stays SPL Token", () => {
  const owner = Keypair.generate().publicKey;
  for (const mint of Object.values(SAMPLE_BY_NAME)) {
    assert.equal(tokenProgramForMint(mint), TOKEN_2022_PROGRAM_ID_STR);
    const got = ataFor(owner, mint);
    const expect = getAssociatedTokenAddressSync(
      new PublicKey(mint),
      owner,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );
    assert.equal(got.toBase58(), expect.toBase58());
    const spl = getAssociatedTokenAddressSync(new PublicKey(mint), owner, true, TOKEN_PROGRAM_ID);
    assert.notEqual(got.toBase58(), spl.toBase58());
  }
  const usdc = ataFor(owner, USDC_MAINNET_MINT);
  assert.equal(
    usdc.toBase58(),
    getAssociatedTokenAddressSync(new PublicKey(USDC_MAINNET_MINT), owner, true, TOKEN_PROGRAM_ID).toBase58(),
  );
});

test("assembled buy has one signer, the owner as fee payer, and Jupiter amounts unchanged", () => {
  const owner = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const config = Keypair.generate().publicKey;
  const userConfig = Keypair.generate().publicKey;
  const programId = new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF");
  const outAmount = "10000000000";
  const minOut = "9900000000";
  const amount = "1000000";
  const raw = buildBody({
    source: Keypair.generate().publicKey,
    outAmount,
    minOut,
    outputMint: ANTH,
    amount,
  });
  const build = parseJupBuild(raw, { outputMint: ANTH, amount: BigInt(amount) });
  assert.equal(build.outAmount, BigInt(outAmount));
  assert.equal(build.otherAmountThreshold, BigInt(minOut));
  const tx = assembleOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    build,
    runIndex: BigInt(4),
    leg: 1,
    mints: [ANTH, OPENAI, SPACEX],
    recentBlockhash: new PublicKey(new Uint8Array(32)).toBase58(),
    cuLimit: 1200,
    createAta: true,
    outputMint: ANTH,
  });
  assert.equal(tx.message.header.numRequiredSignatures, 1);
  assert.equal(keysOf(tx)[0].toBase58(), owner.toBase58());
  const ixs = TransactionMessage.decompile(tx.message).instructions;
  assert.equal(ixs.length, 4);
  assert.equal(ixs[0].data[0], 2);
  assert.equal(ixs[1].data[0], 3);
  assert.equal(ixs[2].programId.toBase58(), ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
  assert.equal(ixs[3].programId.toBase58(), programId.toBase58());
  assert.equal(Buffer.from(ixs[3].data).readBigUInt64LE(113), BigInt(amount));
  assert.equal(Buffer.from(ixs[3].data).readBigUInt64LE(121), BigInt(outAmount));
  assert.equal(Buffer.from(ixs[3].data).readBigUInt64LE(129), BigInt(minOut));
  assert.equal(Buffer.from(ixs[3].data).readUInt32LE(137), ixs[3].data.length - 141);
  assert.equal(ixs[3].keys[8].pubkey.toBase58(), vault.toBase58());
  assert.equal(ixs.some((ix) => ix.keys.some((key) => key.pubkey.toBase58() === "setup-should-not-land")), false);
  assert.ok(txPacketBytes(tx) < 1232);

  assert.throws(() =>
    parseJupBuild(
      {
        ...(raw as Record<string, unknown>),
        swapInstruction: {
          ...((raw as { swapInstruction: object }).swapInstruction),
          programId: "not-jupiter",
        },
      },
      { outputMint: ANTH, amount: BigInt(amount) },
    ),
  );
});

test("UI preview uses the Jupiter multiplier and the 1% sentence", () => {
  const anth = buyPreviewLine({
    mint: ANTH,
    leg: 0,
    usdcRaw: BigInt(1_000_000),
    outAmount: BigInt("10000000000"),
    minOut: BigInt("9900000000"),
    multiplier: 10,
    usdPrice: 20,
    networkFeeLamports: 5000,
    ataRentLamports: 0,
    locale: "pl",
  });
  assert.equal(anth.uiTokens, 100);
  assert.equal(anth.minUiTokens, 99);
  assert.equal(previewHasFeeText(anth, "pl"), true);
  assert.equal(anth.feeText, FEE_DISCLOSURE_PL);
  const sx = buyPreviewLine({
    mint: SPACEX,
    leg: 1,
    usdcRaw: BigInt(1_000_000),
    outAmount: BigInt("2000000000"),
    minOut: BigInt("1900000000"),
    multiplier: 5,
    usdPrice: 120,
    networkFeeLamports: 5000,
    ataRentLamports: 1620520,
    locale: "en",
  });
  assert.equal(sx.uiTokens, 10);
  assert.equal(previewHasFeeText(sx, "en"), true);
  assert.equal(sx.feeText, FEE_DISCLOSURE_EN);
});

function snap(over: Partial<RunSnap> = {}): RunSnap {
  return {
    hasRun: true,
    runIndex: BigInt(3),
    runStatus: 1,
    runOrigin: 2,
    runOpenTs: BigInt(1_000),
    runMints: [ANTH, OPENAI, SPACEX],
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 40,
    ...over,
  };
}

test("run planning always opens a new run; retry is a separate action", () => {
  assert.deepEqual(missingLegs(0b011), [2]);
  assert.deepEqual(missingLegs(0b101), [1]);
  const fresh = planManualBuy(snap({ legsDone: 0b101 }), [ANTH, OPENAI, SPACEX]);
  assert.equal(fresh.kind, "open");
  assert.equal(fresh.supersedes, true);
  assert.equal(fresh.runIndex, BigInt(4));
  assert.deepEqual(fresh.legs, [0, 1, 2]);
  const retry = planManualRetry(snap({ legsDone: 0b101 }));
  assert.ok(retry);
  assert.equal(retry.kind, "continue");
  assert.deepEqual(retry.legs, [1]);
  assert.equal(retry.mints[1], OPENAI);
  assert.equal(retry.slippageBps, 40);
  assert.equal(retry.supersedes, false);
  assert.equal(quoteSlippageBps(0), 50);
  assert.equal(quoteSlippageBps(80), 50);
  const autoOpen = planManualBuy(snap({ runOrigin: 1 }), [ANTH, OPENAI, SPACEX]);
  assert.equal(autoOpen.kind, "open");
  assert.equal(autoOpen.supersedes, true);
  assert.equal(autoOpen.runIndex, BigInt(4));
  const young = planManualBuy(snap({ runOpenTs: BigInt(1) }), [ANTH, OPENAI, SPACEX]);
  const old = planManualBuy(snap({ runOpenTs: BigInt(34_560_001) }), [ANTH, OPENAI, SPACEX]);
  assert.equal(young.runIndex, old.runIndex);
  assert.equal(young.supersedes, old.supersedes);
  assert.equal(young.kind, old.kind);
  assert.equal(progressLabel(snap({ legsDone: 0b011 }), "pl"), "2/3 tokenów kupione");
  assert.equal(progressLabel(snap({ runStatus: 3, legsDone: 0b001 }), "pl"), "Zakup częściowy");
  assert.equal(progressLabel(snap({ legsDone: 0b001, runOpenTs: BigInt(1) }), "pl"), "1/3 tokenów kupione");
  const our = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
  const ourSlip = [
    `Program ${our} invoke [1]`,
    "Program log: AnchorError thrown in programs/predca-mainnet/src/instructions/buy_leg.rs:1. Error Code: SlippageExceeded. Error Number: 6015.",
    `Program ${our} failed: custom program error: 0x177f`,
  ];
  assert.equal(mapBuyError({ logs: ourSlip }), "Cena zmieniła się bardziej niż dopuszczalne — spróbuj ponownie");
  const ourPause = [
    `Program ${our} invoke [1]`,
    "Program log: AnchorError occurred. Error Code: Paused. Error Number: 6012.",
    `Program ${our} failed: custom program error: 0x177c`,
  ];
  assert.equal(mapBuyError({ logs: ourPause }), "Zakupy są chwilowo wstrzymane");
});

test("rent comes from getMinimumBalanceForRentExemption", async () => {
  const seen: number[] = [];
  const rent = await onboardingRent({
    getMinimumBalanceForRentExemption: async (space) => {
      seen.push(space);
      return space * 10;
    },
  });
  assert.deepEqual(seen, [USER_CONFIG_SPACE, VAULT_USDC_SPACE, TOKEN_2022_ATA_SPACE, SPL_ATA_SPACE]);
  assert.equal(rent.userConfigLamports, 3140);
  assert.equal(rent.tokenAtaLamports, 1910);
  const src = readFileSync(new URL("../lib/rent-quote.ts", import.meta.url), "utf8");
  assert.equal(src.includes("2245360"), false);
  assert.equal(src.includes("1620520"), false);
});

test("risk acknowledgement stores only the flag", () => {
  const writes: Record<string, string> = {};
  const storage = {
    getItem: (key: string) => writes[key] ?? null,
    setItem: (key: string, value: string) => {
      writes[key] = value;
    },
  };
  const owner = Keypair.generate().publicKey.toBase58();
  assert.equal(readRiskAck(storage, owner), false);
  writeRiskAck(storage, owner);
  assert.equal(writes[riskAckKey(owner)], "1");
  assert.equal(JSON.stringify(writes).includes("usd"), false);
  assert.equal(readRiskAck(storage, owner), true);
  assert.match(RISK_DISCLOSURE_PL, /pause/);
  assert.match(RISK_DISCLOSURE_PL, /permanent delegate/);
  assert.match(RISK_DISCLOSURE_EN, /permanent delegate/);
});

test("a manual run builds three legs, retries only the failed one, and refuses Jupiter execute", async () => {
  const owner = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const config = Keypair.generate().publicKey;
  const userConfig = Keypair.generate().publicKey;
  const programId = new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF");
  const mints = [ANTH, OPENAI, SPACEX];
  const urls: string[] = [];
  const clock = 1_000_000;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = mintFromJupCall(input);
    urls.push(call.url);
    assert.equal(call.url.includes("/swap/v2/execute"), false);
    assert.equal(call.url.includes("/order"), false);
    assert.equal(/keeper/i.test(call.url), false);
    return jsonResponse(buildBody({
      source: Keypair.generate().publicKey,
      outAmount: "10000000000",
      minOut: "9900000000",
      outputMint: call.mint,
      amount: "1000000",
    }));
  }) as typeof fetch;

  let signed = 0;
  const sims: { sigVerify: boolean; replaceRecentBlockhash: boolean }[] = [];
  const result = await previewOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    card: snap({ hasRun: false, runIndex: BigInt(0), legsDone: 0, runOpenTs: BigInt(0) }),
    requestedMints: mints,
    now: () => clock,
    sleep: async () => {},
    fetchImpl,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async (_tx, cfg) => {
      sims.push(cfg);
      return { err: null, units: 1000, logs: [] };
    },
    signAll: async (txs) => {
      signed = txs.length;
      return txs;
    },
    send: async () => "sig",
    confirm: async () => ({ err: null }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(result.ok, true);
  assert.equal(urls.length, 3);
  assert.equal(signed, 0);
  assert.equal(result.signatures.length, 0);
  const bought = await signPreparedOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    card: snap({ hasRun: false, runIndex: BigInt(0), legsDone: 0, runOpenTs: BigInt(0) }),
    requestedMints: mints,
    now: () => clock,
    sleep: async () => {},
    fetchImpl,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async (_tx, cfg) => {
      sims.push(cfg);
      return { err: null, units: 1000, logs: [] };
    },
    signAll: async (txs) => {
      signed = txs.length;
      return txs;
    },
    send: async () => "sig",
    confirm: async () => ({ err: null }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  }, result.prepared!);
  assert.equal(bought.ok, true);
  assert.equal(urls.length, 3);
  assert.equal(urls.every((url) => url.startsWith("https://api.jup.ag/swap/v2/build?")), true);
  assert.equal(urls.every((url) => url.includes("transactionVersion=0") && url.includes("dynamicSwap=false")), true);
  assert.equal(urls.some((url) => url.includes("onlyDirectRoutes") || url.includes("platformFeeBps") || url.includes("feeAccount") || url.includes("swap-instructions")), false);
  assert.equal(signed, 3);
  assert.equal(sims.every((row) => row.sigVerify === false && row.replaceRecentBlockhash === true), true);
  assert.equal(bought.outcomes.filter((row) => row.ok).length, 3);

  const retryUrls: string[] = [];
  let retryMint = "";
  const slipped = await previewOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    card: snap({ legsDone: 0, runOrigin: 2 }),
    requestedMints: mints,
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = mintFromJupCall(input);
      retryUrls.push(call.url);
      retryMint = call.mint;
      return jsonResponse(buildBody({
        source: vault,
        outAmount: "1000",
        minOut: "900",
        outputMint: call.mint,
        amount: "1000000",
      }));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => {
      if (retryMint === OPENAI) {
        const program = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
        const logs = [
          `Program ${program} invoke [1]`,
          "Program log: AnchorError thrown in programs/predca-mainnet/src/instructions/buy_leg.rs:1. Error Code: SlippageExceeded. Error Number: 6015.",
          `Program ${program} failed: custom program error: 0x177f`,
        ];
        return { err: "Error Number: 6015", units: 10, logs };
      }
      return { err: null, units: 800, logs: [] };
    },
    signAll: async (txs) => txs,
    send: async () => "sig2",
    confirm: async () => ({ err: null }),
    ataExists: Object.fromEntries(mints.map((mint) => [mint, true])),
  });
  assert.equal(slipped.ok, false);
  assert.match(slipped.message ?? "", /Cena zmieniła się/);
  const again: string[] = [];
  await previewOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    card: snap({ legsDone: 0b101 }),
    requestedMints: mints,
    now: () => 8_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = mintFromJupCall(input);
      again.push(call.url);
      return jsonResponse(buildBody({
        source: vault,
        outAmount: "1000",
        minOut: "900",
        outputMint: call.mint,
        amount: "1000000",
      }));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 500, logs: [] }),
    signAll: async (txs) => txs,
    send: async () => "sig3",
    confirm: async () => ({ err: null }),
    ataExists: Object.fromEntries(mints.map((mint) => [mint, true])),
    mode: "retry",
  });
  assert.equal(again.length, 1);
  assert.equal(again[0].includes(OPENAI), true);

  const openAuto = snap({ runOrigin: 1, runIndex: BigInt(3), runStatus: 1 });
  const replaced = await previewOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    card: openAuto,
    requestedMints: mints,
    now: () => 2_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = mintFromJupCall(input);
      return jsonResponse(buildBody({
        source: vault,
        outAmount: "1000",
        minOut: "900",
        outputMint: call.mint,
        amount: "1000000",
      }));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 1, logs: [] }),
    signAll: async (txs) => txs,
    send: async () => "no",
    ataExists: Object.fromEntries(mints.map((mint) => [mint, true])),
  });
  assert.equal(replaced.blocked, false);
  assert.equal(replaced.prepared?.runIndex, openAuto.runIndex + BigInt(1));
  assert.equal(replaced.prepared?.supersedes, true);
  assert.equal(/keeper/i.test(replaced.message ?? ""), false);
});

test("Jupiter 429 blocks the buy and does not keep an old quote", async () => {
  const owner = Keypair.generate().publicKey;
  let calls = 0;
  let signed = false;
  const result = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: owner,
    card: snap({ hasRun: false }),
    requestedMints: [ANTH, OPENAI, SPACEX],
    now: () => 10,
    sleep: async () => {},
    fetchImpl: (async () => {
      calls += 1;
      return jsonResponse({ error: "slow" }, 429);
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 1, logs: [] }),
    signAll: async (txs) => {
      signed = true;
      return txs;
    },
    send: async () => "sig",
  });
  assert.equal(result.ok, false);
  assert.equal(result.message, "Cena niedostępna");
  assert.equal(calls, 1);
  assert.equal(signed, false);
  assert.equal(result.preview.length, 0);
});

test("display prices stay in memory for 30s and are not written to storage", async () => {
  const writes: string[] = [];
  const storage = {
    getItem: () => null,
    setItem: (key: string, value: string) => {
      writes.push(`${key}=${value}`);
    },
  };
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return jsonResponse({
      [ANTH]: { usdPrice: 12, liquidity: 100000 },
    });
  }) as typeof fetch;
  const now = 9_000_000_000_000;
  const first = await fetchJupPrices({ fetchImpl, now: () => now });
  const second = await fetchJupPrices({ fetchImpl, now: () => now + 10_000 });
  assert.equal(first.source, "live");
  assert.equal(second.quotes.Anthropic.usdPrice, 12);
  assert.equal(calls, 1);
  const third = await fetchJupPrices({ fetchImpl, now: () => now + 31_000 });
  assert.equal(calls, 2);
  assert.equal(third.source, "live");
  const isolated = await fetchJupPrices({
    fetchImpl,
    storage,
    now: () => now + 31_000,
  });
  assert.equal(isolated.quotes.Anthropic.usdPrice, 12);
  assert.equal(calls, 3);
  assert.deepEqual(writes, []);
  const down = await fetchJupPrices({
    fetchImpl: (async () => jsonResponse({}, 429)) as typeof fetch,
    storage,
    now: () => now + 31_000,
  });
  assert.equal(down.source, "unavailable");
  assert.equal(down.quotes.Anthropic.usdPrice, null);
  assert.deepEqual(writes, []);
});

test("mainnet modules do not call the devnet price or buy paths", () => {
  const files = [
    "lib/owner-buy.ts",
    "lib/owner-buy-flow.ts",
    "lib/cluster.ts",
    "lib/mainnet-card.ts",
    "lib/mainnet-balances.ts",
    "lib/scaled-ui.ts",
    "lib/disclosures.ts",
    "lib/rent-quote.ts",
    "lib/risk-ack.ts",
    "lib/close-empty-atas.ts",
    "components/MainnetPanels.tsx",
  ];
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal(/price-feed|simulateBuyV3|manual-buy/.test(text), false, file);
  }
});

test("executed price uses the stored multiplier bits", () => {
  const bits = f64ToBits(10);
  const price = executedBuyPriceUsd(BigInt(1_000_000), BigInt("10000000000"), bits, 9);
  assert.ok(price != null);
  assert.ok(Math.abs((price ?? 0) - 0.01) < 1e-9);
});

test("a 314-byte account decodes as the mainnet card", () => {
  const data = Buffer.alloc(314);
  Buffer.from(USER_CONFIG_DISC).copy(data, 0);
  const owner = Keypair.generate().publicKey.toBytes();
  Buffer.from(owner).copy(data, 8);
  data.writeBigUInt64LE(BigInt(3_000_000), 40);
  data[62] = 1;
  data.writeBigUInt64LE(BigInt(7), 63);
  data[71] = 1;
  data[72] = 2;
  const decoded = decodeUserConfig(Uint8Array.from(data));
  assert.equal(decoded.size, 314);
  assert.equal(decoded.mainnet?.runIndex, BigInt(7));
  assert.equal(decoded.mainnet?.runOrigin, 2);
  assert.equal(decoded.card, undefined);
});

test("build url is one v2 request with transactionVersion 0", () => {
  const taker = Keypair.generate().publicKey.toBase58();
  const destination = Keypair.generate().publicKey.toBase58();
  const url = jupBuildUrl({
    outputMint: ANTH,
    amount: BigInt(1000),
    slippageBps: 50,
    maxAccounts: 40,
    taker,
    destinationTokenAccount: destination,
  });
  const params = new URL(url).searchParams;
  assert.match(url, /^https:\/\/api\.jup\.ag\/swap\/v2\/build\?/);
  assert.equal(params.get("transactionVersion"), "0");
  assert.equal(params.get("dynamicSwap"), "false");
  assert.equal(params.get("wrapAndUnwrapSol"), "false");
  assert.equal(params.get("maxAccounts"), "40");
  assert.equal(params.get("taker"), taker);
  assert.equal(params.get("destinationTokenAccount"), destination);
  assert.equal(params.get("onlyDirectRoutes"), null);
  assert.equal(params.get("platformFeeBps"), null);
  assert.equal(params.get("feeAccount"), null);
  assert.equal(url.includes("/execute"), false);
  assert.equal(url.includes("api-key"), false);
  assert.equal(url.includes("swap/v1"), false);
});

test("a route over 1232 bytes is rebuilt with a smaller maxAccounts", async () => {
  const owner = Keypair.generate().publicKey;
  const urls: string[] = [];
  let lastCap = "40";
  const result = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
    card: snap({ hasRun: false }),
    requestedMints: [ANTH, OPENAI, SPACEX],
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = mintFromJupCall(input);
      urls.push(call.url);
      if (call.quote) lastCap = call.quote.searchParams.get("maxAccounts") ?? "40";
      return jsonResponse(
        buildBody({
          source: owner,
          outAmount: "1000",
          minOut: "900",
          outputMint: call.mint,
          amount: "1000000",
          count: lastCap === "40" ? 48 : 8,
        }),
      );
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 100, logs: [] }),
    signAll: async (txs) => txs,
    send: async () => "sig",
    confirm: async () => ({ err: null }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(result.ok, true, result.message ?? "");
  assert.equal(urls.some((url) => url.includes("maxAccounts=40")), true);
  assert.equal(urls.some((url) => url.includes("maxAccounts=32")), true);
  assert.equal(urls.some((url) => url.includes("maxAccounts=24")), false);
});
