/**
 * noir 6.0.4 beta limits. Offline. RPC, Jupiter, and the wallet are mocked.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import {
  BETA_MAX_USDC_PER_TOKEN,
  BETA_MIN_INTERVAL_S,
  BETA_WEEKLY_BUDGET_MAX_RAW,
  FULL_MIN_INTERVAL_S,
  PROGRAM_CONFIG_DISC,
  PROGRAM_CONFIG_LEN,
  autoBudgetOverCap,
  autoIntervalMs,
  autoLimitsActive,
  betaBannerText,
  betaCostText,
  betaMaxUsdLabel,
  clampAutoBudgetUsd,
  configPda,
  decodeBeta,
  gateEnableAuto,
  gateSaveBudget,
  manualBuyBlock,
  manualBuyRestricted,
  manualLegRaw,
  manualTotalRaw,
  nextAutoBuyAtMs,
  readBeta,
  resetBetaCache,
} from "../lib/beta-limits";
import { keeperNextBuyAtMs, type KeeperRunResult } from "../lib/keeper-client";
import { translate } from "../lib/i18n";
import { clearClosedOwnerState } from "../lib/close-account";
import { LS_MANUAL_BUY_USD, scopedLsKey } from "../lib/auto-weekly-buy";
import {
  JUPITER_V6,
  PREDCA_MAINNET_PROGRAM,
  encodeOwnerBuyData,
  mapBuyError,
  planManualBuy,
  type RunSnap,
} from "../lib/owner-buy";
import { previewOwnerBuy } from "../lib/owner-buy-flow";
import { readWithdrawSnapshot } from "../lib/withdraw-all";
import { USDC_MAINNET_MINT } from "../lib/universe";

import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const ANTH = SAMPLE_BY_NAME.Anthropic;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]);

function read(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function sliceFn(src: string, start: string, end: string): string {
  const at = src.indexOf(start);
  const stop = src.indexOf(end, at + start.length);
  assert.ok(at >= 0 && stop > at, start);
  return src.slice(at, stop);
}

function account(flag: number, len = PROGRAM_CONFIG_LEN): Uint8Array {
  const data = new Uint8Array(len);
  data.set(PROGRAM_CONFIG_DISC, 0);
  if (len > 76) data[76] = flag;
  return data;
}

test("decodeBeta reads byte 76 and rejects a short or foreign account", () => {
  assert.equal(decodeBeta(account(1)), true);
  assert.equal(decodeBeta(account(0)), false);
  assert.equal(decodeBeta(account(1, 76)), null);
  const bad = account(1);
  bad[0] ^= 1;
  assert.equal(decodeBeta(bad), null);
  assert.equal(decodeBeta(account(2)), null);
  assert.equal(decodeBeta(null), null);
  assert.equal(decodeBeta(undefined), null);
});

test("readBeta is null for a missing account and for an RPC error", async () => {
  resetBetaCache();
  const seen: string[] = [];
  const missing = {
    getAccountInfo: async (pubkey: PublicKey) => {
      seen.push(pubkey.toBase58());
      return null;
    },
  };
  assert.equal(await readBeta(missing), null);
  assert.equal(await readBeta(missing), null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], configPda().toBase58());
  assert.equal(await readBeta(missing, { fresh: true }), null);
  assert.equal(seen.length, 2);

  resetBetaCache();
  const broken = {
    getAccountInfo: async () => {
      throw new Error("rpc");
    },
  };
  assert.equal(await readBeta(broken, { fresh: true }), null);
});

test("fail-closed limits the automaton only, and the banner copy comes from the constants", () => {
  assert.equal(autoLimitsActive(null), true);
  assert.equal(autoLimitsActive(true), true);
  assert.equal(autoLimitsActive(false), false);
  assert.equal(manualBuyRestricted(null), false);
  assert.equal(manualBuyRestricted(true), false);
  assert.equal(manualBuyRestricted(false), false);

  const pl = "Beta: automatyczne zakupy co 1 h, maks. 1 USD na akcję; ręczne zakupy bez limitu";
  const en = "Beta: automatic purchases every 1 h, max 1 USD per stock; manual purchases have no limit";
  assert.equal(betaBannerText("pl", true), pl);
  assert.equal(betaBannerText("en", true), en);
  assert.equal(betaBannerText("pl", false), null);
  assert.equal(betaBannerText("en", false), null);
  const unknown = betaBannerText("pl", null);
  assert.ok(unknown);
  assert.match(unknown, new RegExp(pl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(unknown, /Status trybu jest sprawdzany/);
  assert.match(unknown, /Rzeczywistym egzekutorem jest program/);
  assert.match(betaBannerText("en", null) ?? "", /Mode status is being checked/);
  assert.equal(betaIntervalHoursLabel(), "1");
  assert.equal(betaMaxUsdLabel(), "3");
});

function betaIntervalHoursLabel(): string {
  return String(BETA_MIN_INTERVAL_S / 60 / 60);
}

test("automaton budget clamps only while auto is on or being enabled", () => {
  assert.deepEqual(clampAutoBudgetUsd(3, true, true), { usd: 3, clamped: false });
  assert.deepEqual(clampAutoBudgetUsd(3.01, true, true), { usd: 3, clamped: true });
  assert.deepEqual(clampAutoBudgetUsd(3.01, null, true), { usd: 3, clamped: true });
  assert.deepEqual(clampAutoBudgetUsd(30, true, false), { usd: 30, clamped: false });
  assert.deepEqual(clampAutoBudgetUsd(30, null, false), { usd: 30, clamped: false });
  assert.deepEqual(clampAutoBudgetUsd(30, false, true), { usd: 30, clamped: false });

  assert.equal(gateSaveBudget(3, true, true).ok, true);
  assert.equal(gateSaveBudget(3.01, true, true).ok, false);
  assert.equal(gateSaveBudget(30, null, true).ok, false);
  assert.equal(gateSaveBudget(30, true, false).ok, true);
  assert.equal(gateSaveBudget(30, false, true).ok, true);
  assert.equal(autoBudgetOverCap(30, true, true), true);
  assert.equal(autoBudgetOverCap(30, true, false), false);
  assert.equal(autoBudgetOverCap(30, false, true), false);

  assert.deepEqual(gateEnableAuto(3, true), { action: "enable", amountUsd: 3 });
  assert.deepEqual(gateEnableAuto(3, null), { action: "enable", amountUsd: 3 });
  assert.equal(gateEnableAuto(30, true).action, "ask");
  assert.equal(gateEnableAuto(30, null).action, "ask");
  assert.deepEqual(gateEnableAuto(30, false), { action: "enable", amountUsd: 30 });

  assert.equal(
    translate("pl", "beta.enableSet", { max: betaMaxUsdLabel() }),
    "Ustaw 3 USD i włącz automat",
  );
  assert.equal(
    translate("pl", "beta.enableKeep"),
    "Zostaw budżet, nie włączaj automatu",
  );
  assert.equal(
    translate("pl", "beta.autoOver", { max: betaMaxUsdLabel() }),
    "automat nie kupi: budżet powyżej 3 USD; obniż go albo wyłącz automat",
  );

  const hook = read("../lib/hooks/useAutoWeeklyBuy.tsx");
  const start = sliceFn(hook, "const startCycle = useCallback", "const tick = useCallback");
  const gateAt = start.indexOf("gateEnableAuto");
  const writeAt = start.indexOf("writeWeeklyBudgetUsd");
  const enableAt = start.indexOf("keeperEnable");
  assert.ok(gateAt >= 0 && gateAt < writeAt && gateAt < enableAt);
  assert.match(start, /action === "ask"/);

  const predca = read("../lib/hooks/usePredca.ts");
  const save = sliceFn(predca, "async function setWeeklyBudget", "const previewBuy");
  const gateSave = save.indexOf("gateSaveBudget");
  const rpc = save.indexOf("setWeeklyBudget(raw)");
  assert.ok(save.indexOf("readBeta(") >= 0 && gateSave >= 0 && gateSave < rpc);
  assert.match(save, /return null/);

  const settings = read("../components/SettingsView.tsx");
  assert.match(settings, /beta\.enableSet/);
  assert.match(settings, /beta\.enableKeep/);
  assert.match(settings, /clampAutoBudgetUsd/);
  const weeklyInput = settings.slice(settings.indexOf('inputMode="decimal"'));
  const onChange = weeklyInput.slice(weeklyInput.indexOf("onChange="), weeklyInput.indexOf("onBlur="));
  assert.match(onChange, /if \(parsed\.ok\) setWeekly\(parsed\.value\)/);
});

test("a manual amount is the owner_buy_leg amount and does not touch the automaton budget", async () => {
  assert.equal(manualTotalRaw(50), BigInt(50_000_000));
  assert.equal(manualLegRaw(50), BigInt(16_666_666));
  assert.equal(manualLegRaw(0), BigInt(0));
  assert.equal(manualBuyBlock(0, 100), "zero");
  assert.equal(manualBuyBlock(50, 10), "vault");
  assert.equal(manualBuyBlock(50, 50), "ok");

  const mints = [ANTH, OPENAI, SPACEX];
  const card: RunSnap = {
    hasRun: true,
    runIndex: BigInt(4),
    runStatus: 1,
    runOrigin: 1,
    runOpenTs: BigInt(1),
    runMints: mints,
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 50,
  };
  const leg = manualLegRaw(50);
  const plan = planManualBuy(card, mints, leg);
  assert.equal(plan.usdcRaw, leg);
  assert.notEqual(plan.usdcRaw, card.weeklyBudget / BigInt(3));

  const encoded = encodeOwnerBuyData({
    runIndex: plan.runIndex,
    leg: 0,
    mints,
    amount: leg,
    quotedOut: BigInt(9),
    minOut: BigInt(8),
    jupData: new Uint8Array([1, 2, 3, 4]),
  });
  assert.equal(Buffer.from(encoded).readBigUInt64LE(113), leg);
  assert.equal(Buffer.from(encoded).readBigUInt64LE(121), BigInt(9));
  assert.equal(Buffer.from(encoded).readBigUInt64LE(129), BigInt(8));
  assert.equal(Buffer.from(encoded).readUInt32LE(137), 4);

  const owner = Keypair.generate().publicKey;
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    assert.notEqual((init?.method ?? "GET").toUpperCase(), "POST");
    const quote = url.includes("/swap/v2/build") ? new URL(url) : null;
    const mint = quote?.searchParams.get("outputMint") ?? ANTH;
    const amount = quote?.searchParams.get("amount") ?? "0";
    const data = Buffer.alloc(24);
    Buffer.from(ROUTE_V2).copy(data, 0);
    const accounts = [];
    for (let i = 0; i < 12; i++) {
      accounts.push({
        pubkey: Keypair.generate().publicKey.toBase58(),
        isSigner: i === 0,
        isWritable: i < 4,
      });
    }
    return new Response(
      JSON.stringify({
        inputMint: USDC_MAINNET_MINT,
        outputMint: mint,
        inAmount: amount,
        outAmount: "10000000000",
        otherAmountThreshold: "9900000000",
        routePlan: [
          { swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint: mint }, percent: 100 },
        ],
        swapInstruction: {
          programId: JUPITER_V6,
          accounts,
          data: data.toString("base64"),
        },
        addressesByLookupTableAddress: {},
        transactionVersion: 0,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const result = await previewOwnerBuy({
    owner,
    config: Keypair.generate().publicKey,
    userConfig: Keypair.generate().publicKey,
    vault: Keypair.generate().publicKey,
    programId: new PublicKey(PREDCA_MAINNET_PROGRAM),
    card,
    requestedMints: mints,
    manualLegRaw: leg,
    now: () => 1_000_000,
    sleep: async () => {},
    fetchImpl,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 1000, logs: [] }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(result.prepared?.usdcRaw, leg);
  const quotes = urls.filter((url) => url.includes("/swap/v2/build"));
  assert.equal(quotes.length, 3);
  assert.equal(urls.some((url) => url.includes("swap/v1") || url.includes("swap-instructions")), false);
  for (const url of quotes) {
    const query = new URL(url);
    assert.equal(query.searchParams.get("amount"), leg.toString());
    assert.equal(query.searchParams.get("transactionVersion"), "0");
    assert.equal(query.searchParams.get("dynamicSwap"), "false");
    assert.equal(query.searchParams.get("maxAccounts"), "40");
    assert.equal(query.searchParams.get("onlyDirectRoutes"), null);
    assert.equal(query.searchParams.get("platformFeeBps"), null);
    assert.equal(query.searchParams.get("feeAccount"), null);
  }
  assert.ok(result.prepared);
  for (const row of result.prepared.legs) {
    const ixs = TransactionMessage.decompile(row.tx.message).instructions;
    const buy = ixs.find((ix) => ix.programId.toBase58() === PREDCA_MAINNET_PROGRAM);
    assert.ok(buy);
    assert.equal(Buffer.from(buy.data).readBigUInt64LE(113), leg);
    assert.equal(Buffer.from(buy.data).readBigUInt64LE(121), BigInt("10000000000"));
    assert.equal(Buffer.from(buy.data).readBigUInt64LE(129), BigInt("9900000000"));
  }

  const overview = read("../components/OverviewView.tsx");
  const purchase = sliceFn(overview, "async function handlePurchase", "const depositPresentation");
  assert.equal(purchase.includes("setWeeklyBudget"), false);
  assert.equal(purchase.includes("readBeta"), false);
  assert.equal(purchase.includes("runOpenTs"), false);
  assert.equal(purchase.includes("3600"), false);
  assert.match(purchase, /parseManualTotalUsd\(manualText\)/);
  assert.match(purchase, /if \(totalUsd == null\) return/);
  assert.equal(purchase.includes("manualBuyUsd"), false);
  assert.match(overview, /beta\.manualAmount/);

  const submit = sliceFn(
    read("../lib/hooks/usePredca.ts"),
    "async function submitMainnetBuy",
    "async function signMainnetBuy",
  );
  assert.match(submit, /manualLegRaw/);
  assert.equal(submit.includes("setWeeklyBudget"), false);
  assert.equal(submit.includes("readBeta"), false);
  assert.equal(submit.includes("runOpenTs"), false);
});

test("the automaton next buy is one hour in beta and seven days after", () => {
  const anchor = 1_700_000_000_000;
  assert.equal(nextAutoBuyAtMs(anchor, true), anchor + BETA_MIN_INTERVAL_S * 1000);
  assert.equal(nextAutoBuyAtMs(anchor, null), anchor + BETA_MIN_INTERVAL_S * 1000);
  assert.equal(nextAutoBuyAtMs(anchor, false), anchor + FULL_MIN_INTERVAL_S * 1000);
  assert.equal(autoIntervalMs(true), BETA_MIN_INTERVAL_S * 1000);
  assert.equal(autoIntervalMs(false), FULL_MIN_INTERVAL_S * 1000);
  const status = {
    ok: true,
    lastRunTs: anchor,
    nextAt: anchor + 50,
    runOpenTs: 1,
  } as KeeperRunResult;
  assert.equal(keeperNextBuyAtMs(status, undefined, true), anchor + BETA_MIN_INTERVAL_S * 1000);
  assert.equal(keeperNextBuyAtMs(status, undefined, false), anchor + FULL_MIN_INTERVAL_S * 1000);
  assert.equal(keeperNextBuyAtMs(status, undefined, null), anchor + BETA_MIN_INTERVAL_S * 1000);
  assert.equal(keeperNextBuyAtMs({ ok: true, nextAt: anchor + 50 }), anchor + 50);
});

test("mainnet errors 6005, 6025, and 6026 have Polish and English sentences", () => {
  const program = PREDCA_MAINNET_PROGRAM;
  const logs = (code: number, name: string) => ({
    logs: [
      `Program ${program} invoke [1]`,
      `Program log: AnchorError thrown in programs/predca-mainnet/src/lib.rs:1. Error Code: ${name}. Error Number: ${code}.`,
      `Program ${program} failed: custom program error: 0x${code.toString(16)}`,
    ],
  });
  for (const locale of ["pl", "en"] as const) {
    const soon = mapBuyError(logs(6005, "TooSoon"), locale);
    const ended = mapBuyError(logs(6025, "BetaAlreadyEnded"), locale);
    const limit = mapBuyError(logs(6026, "BetaLimit"), locale);
    assert.equal(soon, translate(locale, "mainnet.buy.6005"));
    assert.equal(ended, translate(locale, "mainnet.buy.6025"));
    assert.equal(limit, translate(locale, "mainnet.buy.6026"));
    assert.equal(/7 dni|7 days/.test(soon), false);
    assert.notEqual(ended, "mainnet.buy.6025");
    assert.notEqual(limit, "mainnet.buy.6026");
  }
});

test("the cost line uses the rent and the SOL price and has no written price", () => {
  const low = betaCostText({
    locale: "pl",
    rentLamports: 2_039_280,
    solUsd: 100,
    feeUsd: 0.0002,
  });
  const high = betaCostText({
    locale: "pl",
    rentLamports: 2_039_280,
    solUsd: 250,
    feeUsd: 0.0002,
  });
  assert.notEqual(low, high);
  assert.match(low, /USD/);
  assert.match(high, /%/);
  const bare = betaCostText({
    locale: "en",
    rentLamports: null,
    solUsd: null,
    feeUsd: null,
  });
  assert.equal(/\d/.test(bare), false);
  const noRate = betaCostText({
    locale: "pl",
    rentLamports: 2_039_280,
    solUsd: null,
    feeUsd: 0.01,
  });
  assert.equal(/\d/.test(noRate), false);

  const src = read("../lib/beta-limits.ts");
  const body = src.slice(src.indexOf("export function betaCostText"));
  assert.equal(/\d+\s*USD/.test(body), false);
  assert.equal(/\$\d/.test(body), false);
  assert.equal(/solUsd\s*=\s*\d/.test(body), false);
  assert.equal(body.includes("150"), false);
  const banner = read("../components/BetaBanner.tsx");
  assert.match(banner, /tokenAtaRentLamports\(/);
  assert.match(banner, /fetchSolUsd\(/);
  assert.match(banner, /betaCostText\(/);
});

test("withdraw, close, and deposit do not read beta or call fetch", async () => {
  const predca = read("../lib/hooks/usePredca.ts");
  const overview = read("../components/OverviewView.tsx");
  const bodies = [
    sliceFn(predca, "async function depositUsdc", "async function sendWithdrawInstructions"),
    sliceFn(predca, "async function sendWithdrawInstructions", "async function setWeeklyBudget"),
    sliceFn(predca, "async function closeAccount", "async function signOwnerTxs"),
    sliceFn(overview, "async function submitDeposit", "async function submitWithdraw"),
    sliceFn(overview, "async function submitWithdraw", "async function handlePurchase"),
  ];
  for (const body of bodies) {
    assert.equal(body.includes("readBeta"), false);
    assert.equal(body.includes("fetch("), false);
    assert.equal(body.includes("configPda"), false);
  }
  const closeClick = overview.slice(overview.indexOf("predca.closeAccount"));
  assert.equal(closeClick.slice(0, 200).includes("readBeta"), false);

  const seen: string[] = [];
  const config = configPda().toBase58();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("fetch");
  }) as typeof fetch;
  try {
    const owner = Keypair.generate().publicKey;
    const snapshot = await readWithdrawSnapshot(
      {
        getTokenAccountBalance: async () => ({ value: { amount: "1000000" } }),
        getAccountInfo: async (pubkey: PublicKey) => {
          seen.push(pubkey.toBase58());
          if (pubkey.toBase58() === config) throw new Error("config");
          return { lamports: 1 };
        },
        getBalance: async () => 2_000_000_000,
        getMinimumBalanceForRentExemption: async () => 890880,
      },
      owner,
      new PublicKey(USDC_MAINNET_MINT),
    );
    assert.equal(snapshot.vaultRaw, BigInt(1_000_000));
    assert.equal(seen.includes(config), false);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const store = new Map<string, string>();
  const ownerKey = "Owner111";
  store.set(scopedLsKey(LS_MANUAL_BUY_USD, ownerKey), "50");
  store.set(scopedLsKey("noir3.predca_weekly_budget_usd", ownerKey), "30");
  const storage = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    clear() {
      store.clear();
    },
  };
  clearClosedOwnerState(storage, ownerKey);
  assert.equal(store.has(scopedLsKey(LS_MANUAL_BUY_USD, ownerKey)), false);
});

test("constants match the program fixture and the UI has no interval literals", () => {
  const fixture = JSON.parse(read("./fixtures/beta-limits.json")) as {
    betaMinIntervalSecs: number;
    betaMaxUsdcPerToken: number;
    fullMinIntervalSecs: number;
  };
  assert.equal(BETA_MIN_INTERVAL_S, fixture.betaMinIntervalSecs);
  assert.equal(BETA_MAX_USDC_PER_TOKEN, fixture.betaMaxUsdcPerToken);
  assert.equal(FULL_MIN_INTERVAL_S, fixture.fullMinIntervalSecs);
  assert.equal(BETA_WEEKLY_BUDGET_MAX_RAW, 3 * fixture.betaMaxUsdcPerToken);

  const idl = JSON.parse(read("../idl/predca-mainnet.json")) as {
    instructions: { name: string; args: { name: string }[] }[];
    accounts: { name: string; discriminator?: number[] }[];
    types?: { name: string; type?: { fields?: { name: string }[] } }[];
  };
  const ix = idl.instructions.find((row) => row.name === "owner_buy_leg");
  assert.deepEqual(
    ix?.args.map((arg) => arg.name),
    ["run_index", "leg", "mints", "amount", "quoted_out", "min_out", "jup_data"],
  );
  const disc = idl.accounts.find((row) => row.name === "ProgramConfig")?.discriminator;
  assert.deepEqual(disc, [...PROGRAM_CONFIG_DISC]);
  const fields = idl.types?.find((row) => row.name === "ProgramConfig")?.type?.fields ?? [];
  assert.equal(fields.some((field) => field.name === "beta"), true);

  const hits: string[] = [];
  function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name === "out") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      if (path.endsWith("lib/beta-limits.ts")) continue;
      const text = readFileSync(path, "utf8");
      if (text.includes("3600") || text.includes("604800")) hits.push(path);
    }
  }
  walk(new URL("../components", import.meta.url).pathname);
  walk(new URL("../lib", import.meta.url).pathname);
  assert.deepEqual(hits, []);
});
