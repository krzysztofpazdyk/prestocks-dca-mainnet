/**
 * noir 6.0.3 manual buy. Offline. Fetch and RPC are mocked.
 * No devnet or mainnet transaction is sent.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ataFor } from "../lib/ata";
import { translate } from "../lib/i18n";
import {
  JUPITER_V6,
  PREDCA_MAINNET_PROGRAM,
  assembleOwnerBuy,
  classifyBuyFailure,
  jupBuildUrl,
  mapBuyError,
  parseJupBuild,
  quoteHasNoRoute,
  rewriteSwapAccounts,
  routeLayout,
  routePlanIsDirect,
  type JupAccount,
  type RunSnap,
} from "../lib/owner-buy";
import { previewOwnerBuy } from "../lib/owner-buy-flow";
import { USDC_MAINNET_MINT } from "../lib/universe";

import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const SOL = "So11111111111111111111111111111111111111112";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const POLY = SAMPLE_BY_NAME.Polymarket;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const ANTH = SAMPLE_BY_NAME.Anthropic;
const KALSHI = SAMPLE_BY_NAME.Kalshi;
const ANDURIL = SAMPLE_BY_NAME.Anduril;
const OURS = PREDCA_MAINNET_PROGRAM;
const UNKNOWN = translate("pl", "mainnet.purchaseUnknown");
const NO_DIRECT = translate("pl", "mainnet.noDirectRoute");
const SLIP = translate("pl", "mainnet.jupiterSlippage");
const ROUTE_FAIL = translate("pl", "mainnet.jupiterRoute");

const DISC = {
  routeV2: Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]),
  sharedV2: Uint8Array.from([209, 152, 83, 147, 124, 254, 216, 233]),
  route: Uint8Array.from([229, 23, 203, 151, 122, 227, 173, 42]),
  shared: Uint8Array.from([193, 32, 155, 51, 65, 214, 156, 129]),
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function snap(mints: string[], over: Partial<RunSnap> = {}): RunSnap {
  return {
    hasRun: false,
    runIndex: BigInt(0),
    runStatus: 0,
    runOrigin: 2,
    runOpenTs: BigInt(0),
    runMints: mints,
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 50,
    ...over,
  };
}

function directPlan(outputMint: string, parts = 1) {
  return Array.from({ length: parts }, () => ({
    swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint },
    percent: Math.floor(100 / parts),
  }));
}

function hopPlan(outputMint: string, mid: string) {
  return [
    { swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint: mid }, percent: 100 },
    { swapInfo: { inputMint: mid, outputMint }, percent: 100 },
  ];
}

function swapAccounts(count: number, sourceAt: number, source: string, destAt: number, dest: string, copies: number[]): JupAccount[] {
  const rows: JupAccount[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      pubkey: Keypair.generate().publicKey.toBase58(),
      isSigner: i === 0,
      isWritable: i === 4 ? false : i < 6,
    });
  }
  rows[sourceAt].pubkey = source;
  rows[destAt].pubkey = dest;
  for (const index of copies) rows[index].pubkey = index % 2 === 0 ? dest : source;
  return rows;
}

function ixBody(outputMint: string, data: Uint8Array, accounts: JupAccount[], setupPubkey?: string) {
  const dataB64 = Buffer.from(data).toString("base64");
  return {
    inputMint: USDC_MAINNET_MINT,
    outputMint,
    inAmount: "1000000",
    outAmount: "1000",
    otherAmountThreshold: "900",
    routePlan: directPlan(outputMint),
    swapInstruction: { programId: JUPITER_V6, accounts, data: dataB64 },
    setupInstructions: setupPubkey
      ? [{ programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", accounts: [{ pubkey: setupPubkey, isSigner: false, isWritable: true }], data: "AQ==" }]
      : [],
    addressesByLookupTableAddress: {},
    transactionVersion: 0,
  };
}

function ourLines(code: number, name: string, form: "thrown" | "occurred" = "thrown"): string[] {
  const anchor =
    form === "thrown"
      ? `Program log: AnchorError thrown in programs/predca-mainnet/src/instructions/buy_leg.rs:1. Error Code: ${name}. Error Number: ${code}. Error Message: ${name}.`
      : `Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}. Error Message: ${name}.`;
  return [
    `Program ${OURS} invoke [1]`,
    anchor,
    `Program ${OURS} failed: custom program error: 0x${code.toString(16)}`,
  ];
}

test("build url is one v2 request and a direct route is not a query flag", () => {
  const taker = Keypair.generate().publicKey.toBase58();
  const destination = Keypair.generate().publicKey.toBase58();
  const url = jupBuildUrl({
    outputMint: POLY,
    amount: BigInt(1_000_000),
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
  assert.equal(url.includes("swap/v1"), false);
  assert.equal(quoteHasNoRoute({ error: "No routes found" }), true);
  assert.equal(routePlanIsDirect(directPlan(KALSHI, 2), KALSHI), true);
  assert.equal(routePlanIsDirect(hopPlan(POLY, SOL), POLY), false);
  assert.equal(routePlanIsDirect(hopPlan(POLY, USDT), POLY), false);
});

function recordedBuild(raw: Record<string, unknown>): Record<string, unknown> {
  return { ...raw, transactionVersion: raw.transactionVersion ?? 0 };
}

test("recorded routes rewrite every source and destination copy", () => {
  const v1 = JSON.parse(readFileSync(new URL("./fixtures/jup-v1-kalshi-route.json", import.meta.url), "utf8"));
  const v2 = JSON.parse(readFileSync(new URL("./fixtures/jup-v2-kalshi-route.json", import.meta.url), "utf8"));
  const owner = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const dest = ataFor(owner, KALSHI);
  const v1Build = recordedBuild({
    ...v1.quote,
    swapInstruction: v1.swapInstruction,
    setupInstructions: v1.setupInstructions,
    addressLookupTableAddresses: v1.addressLookupTableAddresses,
  });
  for (const [label, raw] of [
    ["v1", v1Build],
    ["v2", recordedBuild(v2)],
  ] as const) {
    const build = parseJupBuild(raw, { outputMint: KALSHI, amount: BigInt(1000000) });
    const layout = routeLayout(build.data);
    const originalSource = build.accounts[layout.source].pubkey;
    const originalDest = build.accounts[layout.destination].pubkey;
    const sourceCopies = build.accounts.filter((row) => row.pubkey === originalSource).length;
    const destCopies = build.accounts.filter((row) => row.pubkey === originalDest).length;
    assert.ok(sourceCopies >= 2, label);
    assert.ok(destCopies >= 2, label);
    const rewritten = rewriteSwapAccounts(build, vault, dest);
    assert.equal(rewritten.filter((row) => row.pubkey === originalSource).length, 0, label);
    assert.equal(rewritten.filter((row) => row.pubkey === originalDest).length, 0, label);
    assert.equal(rewritten.filter((row) => row.pubkey === vault.toBase58()).length, sourceCopies, label);
    assert.equal(rewritten.filter((row) => row.pubkey === dest.toBase58()).length, destCopies, label);
    assert.equal(rewritten.every((row) => row.isSigner === false), true, label);
    assert.equal(rewritten[layout.source].isWritable, true);
    assert.equal(rewritten[layout.destination].isWritable, true);
  }
  // The setup payer is also the route authority, so it stays in the swap accounts.
  // Jupiter's ATA setup instruction stays out. System program is an account of
  // owner_buy_leg (the price-ref create), not its own instruction.
  const build = parseJupBuild(v1Build, { outputMint: KALSHI, amount: BigInt(1000000) });
  const tx = assembleOwnerBuy({
    owner,
    config: Keypair.generate().publicKey,
    userConfig: Keypair.generate().publicKey,
    vault,
    programId: new PublicKey(OURS),
    build,
    runIndex: BigInt(1),
    leg: 0,
    mints: [KALSHI, ANDURIL, ANTH],
    recentBlockhash: new PublicKey(new Uint8Array(32)).toBase58(),
    cuLimit: 50_000,
    createAta: false,
    outputMint: KALSHI,
  });
  const ixs = TransactionMessage.decompile(tx.message).instructions;
  const buy = ixs.find((ix) => ix.programId.toBase58() === OURS);
  assert.ok(buy);
  assert.equal(buy.keys[6]?.pubkey.toBase58(), "11111111111111111111111111111111");
  assert.equal(ixs.some((ix) => ix.programId.toBase58() === "11111111111111111111111111111111"), false);
  assert.equal(ixs.some((ix) => ix.programId.toBase58() === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), false);
  assert.equal(ixs.length, 3);
});

test("synthetic V2 and V1 shared-account layouts rewrite hidden copies", () => {
  const owner = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const cases = [
    { disc: DISC.routeV2, source: 1, dest: 2, hidden: [9, 11] },
    { disc: DISC.sharedV2, source: 2, dest: 5, hidden: [12, 14] },
    { disc: DISC.route, source: 2, dest: 3, hidden: [10, 13] },
    { disc: DISC.shared, source: 3, dest: 6, hidden: [14, 16] },
  ];
  for (const row of cases) {
    const source = Keypair.generate().publicKey.toBase58();
    const takerDest = Keypair.generate().publicKey.toBase58();
    const accounts = swapAccounts(20, row.source, source, row.dest, takerDest, row.hidden);
    accounts[row.hidden[0]].pubkey = source;
    accounts[row.hidden[1]].pubkey = takerDest;
    const untouched = accounts[8].pubkey;
    const writable = accounts[8].isWritable;
    const build = parseJupBuild(ixBody(KALSHI, row.disc, accounts), { outputMint: KALSHI, amount: BigInt(1000000) });
    const dest = ataFor(owner, KALSHI);
    const rewritten = rewriteSwapAccounts(build, vault, dest);
    assert.equal(rewritten[row.source].pubkey, vault.toBase58());
    assert.equal(rewritten[row.dest].pubkey, dest.toBase58());
    assert.equal(rewritten[row.hidden[0]].pubkey, vault.toBase58());
    assert.equal(rewritten[row.hidden[1]].pubkey, dest.toBase58());
    assert.equal(rewritten[8].pubkey, untouched);
    assert.equal(rewritten[8].isWritable, writable);
    assert.equal(rewritten[8].isSigner, false);
  }
});

test("multi-hop routes are skipped and a direct route is still bought", async () => {
  const owner = Keypair.generate().publicKey;
  const posts: string[] = [];
  const sims: string[] = [];
  const hops: Record<string, ReturnType<typeof hopPlan> | ReturnType<typeof directPlan>> = {
    [POLY]: hopPlan(POLY, SOL),
    [SPACEX]: hopPlan(SPACEX, USDT),
    [OPENAI]: hopPlan(OPENAI, SOL),
  };
  const skipped = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: new PublicKey(OURS),
    card: snap([POLY, SPACEX, OPENAI]),
    requestedMints: [POLY, SPACEX, OPENAI],
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      assert.notEqual((init?.method ?? "GET").toUpperCase(), "POST");
      posts.push(url);
      const mint = new URL(url).searchParams.get("outputMint") ?? POLY;
      assert.equal(new URL(url).searchParams.get("onlyDirectRoutes"), null);
      assert.equal(new URL(url).searchParams.get("transactionVersion"), "0");
      return jsonResponse({
        inputMint: USDC_MAINNET_MINT,
        outputMint: mint,
        inAmount: "1000000",
        outAmount: "10",
        otherAmountThreshold: "9",
        routePlan: hops[mint],
        transactionVersion: 0,
      });
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => {
      sims.push("sim");
      return { err: null, units: 10, logs: [] };
    },
    signAll: async () => {
      throw new Error("should not sign");
    },
    send: async () => "no",
  });
  assert.equal(skipped.prepared, null);
  assert.equal(posts.length, 3);
  assert.equal(posts.every((url) => url.startsWith("https://api.jup.ag/swap/v2/build?")), true);
  assert.equal(sims.length, 0);
  assert.equal(skipped.preview.length, 3);
  assert.equal(skipped.preview.every((line) => line.skipped && line.skipReason === NO_DIRECT), true);
  assert.equal(skipped.message, NO_DIRECT);
  assert.equal(skipped.message?.includes("Zakup nie powiódł się"), false);
  assert.equal(skipped.fetches.every((url) => url.startsWith("https://api.jup.ag/swap/v2/build?")), true);
  assert.equal(skipped.fetches.some((url) => url.includes("swap/v1") || url.includes("onlyDirectRoutes")), false);

  const setupKey = Keypair.generate().publicKey.toBase58();
  const bodies = new Map<string, unknown>();
  const plans: Record<string, unknown> = {
    [ANTH]: hopPlan(ANTH, USDT),
    [KALSHI]: directPlan(KALSHI, 1),
    [ANDURIL]: directPlan(ANDURIL, 2),
  };
  const mixed = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig: owner,
    vault: Keypair.generate().publicKey,
    programId: new PublicKey(OURS),
    card: snap([ANTH, KALSHI, ANDURIL]),
    requestedMints: [ANTH, KALSHI, ANDURIL],
    now: () => 8_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      assert.notEqual((init?.method ?? "GET").toUpperCase(), "POST");
      assert.equal(init?.body, undefined);
      const params = new URL(url).searchParams;
      assert.equal(params.get("transactionVersion"), "0");
      assert.equal(params.get("dynamicSwap"), "false");
      assert.equal(params.get("onlyDirectRoutes"), null);
      assert.equal(params.get("platformFeeBps"), null);
      assert.equal(params.get("feeAccount"), null);
      const mint = params.get("outputMint") ?? ANTH;
      const source = Keypair.generate().publicKey.toBase58();
      const takerDest = Keypair.generate().publicKey.toBase58();
      const accounts = swapAccounts(16, 1, source, 2, takerDest, [12, 13]);
      accounts[12].pubkey = source;
      accounts[13].pubkey = takerDest;
      const body = ixBody(mint, DISC.routeV2, accounts, setupKey);
      (body as { routePlan: unknown }).routePlan = plans[mint];
      bodies.set(mint, body);
      return jsonResponse(body);
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async (tx: VersionedTransaction) => {
      const ixs = TransactionMessage.decompile(tx.message).instructions;
      const keys = ixs.flatMap((ix) => ix.keys.map((key) => key.pubkey.toBase58()));
      assert.equal(keys.includes(setupKey), false);
      sims.push("bought");
      return { err: null, units: 100, logs: [] };
    },
    signAll: async (txs) => txs,
    send: async () => "sig",
    ataExists: { [ANTH]: true, [KALSHI]: true, [ANDURIL]: true },
  });
  assert.equal(mixed.prepared?.legs.map((leg) => leg.mint).join(","), `${KALSHI},${ANDURIL}`);
  const skippedLine = mixed.preview.find((line) => line.mint === ANTH);
  assert.equal(skippedLine?.skipped, true);
  assert.equal(skippedLine?.skipReason, NO_DIRECT);
  assert.equal(mixed.preview.filter((line) => !line.skipped).length, 2);
  assert.equal(sims.filter((row) => row === "bought").length, 2);
  assert.equal(mixed.message, NO_DIRECT);
});

test("errors are classified by the program that emitted them", () => {
  const dex = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
  const jupSlip = [
    `Program ${OURS} invoke [1]`,
    `Program ${JUPITER_V6} invoke [2]`,
    `Program ${dex} invoke [3]`,
    `Program ${dex} success`,
    `Program ${JUPITER_V6} invoke [3]`,
    `Program ${JUPITER_V6} success`,
    `Program ${JUPITER_V6} failed: custom program error: 0x1771`,
    `Program ${OURS} failed: custom program error: 0x1771`,
  ];
  assert.equal(classifyBuyFailure({ logs: jupSlip }).kind, "jupiter_slippage");
  assert.equal(mapBuyError({ logs: jupSlip }), SLIP);
  assert.equal(mapBuyError({ logs: jupSlip }, "en"), translate("en", "mainnet.jupiterSlippage"));
  assert.equal(SLIP.includes("Zakup nie powiódł się"), false);

  const jupAnchor = [
    `Program ${OURS} invoke [1]`,
    `Program ${JUPITER_V6} invoke [2]`,
    "Program log: AnchorError occurred. Error Code: SlippageToleranceExceeded. Error Number: 6001.",
    `Program ${JUPITER_V6} failed: custom program error: 0x1771`,
    `Program ${OURS} failed: custom program error: 0x1771`,
  ];
  assert.equal(mapBuyError({ logs: jupAnchor }), SLIP);

  for (const code of [6002, 6013, 6016]) {
    const logs = [
      `Program ${OURS} invoke [1]`,
      `Program ${JUPITER_V6} invoke [2]`,
      `Program log: AnchorError thrown in programs/jupiter/src/lib.rs:1. Error Code: Whatever. Error Number: ${code}.`,
      `Program ${JUPITER_V6} failed: custom program error: 0x${code.toString(16)}`,
      `Program ${OURS} failed: custom program error: 0x${code.toString(16)}`,
    ];
    assert.equal(mapBuyError({ logs }), ROUTE_FAIL, String(code));
    assert.equal(mapBuyError({ logs }).includes("vault"), false);
    assert.equal(mapBuyError({ logs }).includes("BadJupiter"), false);
  }

  const dexFail = [
    `Program ${OURS} invoke [1]`,
    `Program ${JUPITER_V6} invoke [2]`,
    `Program ${dex} invoke [3]`,
    `Program ${dex} failed: custom program error: 0x1`,
    `Program ${JUPITER_V6} failed: custom program error: 0x1789`,
    `Program ${OURS} failed: custom program error: 0x177d`,
  ];
  assert.equal(mapBuyError({ logs: dexFail }), ROUTE_FAIL);

  const expected: Record<number, string> = {
    6001: translate("pl", "mainnet.buy.6001"),
    6002: "Za mało USDC w vaultcie.",
    6013: "Trasa swapu została odrzucona.",
    6016: "Spadek USDC w vaultcie nie zgadza się z kwotą nogi.",
    6017: "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
    6018: "Ta noga jest już kupiona.",
    6022: "Ten token nie jest na liście PreStocks.",
    6023: "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
  };
  for (const [code, text] of Object.entries(expected)) {
    const logs = ourLines(Number(code), "Name", Number(code) === 6018 ? "occurred" : "thrown");
    assert.equal(mapBuyError({ logs }), text, code);
    assert.equal(text.includes("Zakup nie powiódł się"), false, code);
    assert.equal(/keeper/i.test(text), false, code);
  }
  assert.equal(mapBuyError({ logs: ourLines(6001, "ZeroAmount") }), expected[6001]);
  assert.notEqual(mapBuyError({ logs: ourLines(6001, "ZeroAmount") }), SLIP);

  const mixed = [
    `Program ${OURS} invoke [1]`,
    `Program ${JUPITER_V6} invoke [2]`,
    `Program ${JUPITER_V6} success`,
    "Program log: AnchorError thrown in programs/predca-mainnet/src/instructions/buy_leg.rs:221. Error Code: InsufficientVault. Error Number: 6002. Error Message: Insufficient vault balance.",
    `Program ${OURS} failed: custom program error: 0x1772`,
  ];
  assert.equal(classifyBuyFailure({ logs: mixed }).kind, "ours");
  assert.equal(mapBuyError({ logs: mixed }), "Za mało USDC w vaultcie.");

  assert.equal(mapBuyError("Error Number: 6015"), translate("pl", "tx.err.rpcDown", { detail: "" }));
  assert.equal(mapBuyError(new Error("User rejected the request.")), translate("pl", "tx.err.walletRejected"));
  assert.match(mapBuyError({ logs: [`Program ${OURS} invoke [1]`, `Program ${OURS} failed`] }), /Zakup nie powiódł się/);
  assert.match(mapBuyError({ logs: [`Program ${OURS} invoke [1]`, `Program ${OURS} failed`] }), /historię/);
  assert.equal(/keeper/i.test(SLIP + ROUTE_FAIL + NO_DIRECT + UNKNOWN), false);
  assert.equal(translate("en", "mainnet.noDirectRoute").includes("direct route"), true);
});

test("the sign button is hidden when every preview line is skipped", () => {
  const src = readFileSync(new URL("../components/MainnetPanels.tsx", import.meta.url), "utf8");
  assert.match(src, /preview\.lines\.some\(\(line\) => !line\.skipped\)/);
});
