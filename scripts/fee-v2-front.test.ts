/**
 * Fee v2 front: consent copy, history fee, and one Jupiter `/swap/v2/build`.
 * Offline. Fetch is mocked. No network and no transaction is sent.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";
import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { feeUsdFromRaw, formatFeeAmount, historyFeeLabel } from "../lib/fee-display";
import { FEE_DISCLOSURE_EN, FEE_DISCLOSURE_PL, PRICE_UNAVAILABLE_PL } from "../lib/disclosures";
import { entryToRunRecord, type HistoryEntry } from "../lib/history-entry";
import { foldBuyLegEntries } from "../lib/history-events";
import { PROGRAM_CONFIG_DISC } from "../lib/beta-limits";
import { translate } from "../lib/i18n";
import {
  FEE_TERMS_V2_LINE,
  buildSiwsKeeperMessage,
  clearStatusAuthCache,
  keeperDisable,
  keeperEnable,
  keeperLoginStatus,
  keeperPushPrefs,
  keeperRegister,
  keeperRun,
  showFeeConsentPrompt,
} from "../lib/keeper-client";
import {
  JUPITER_V6,
  buyPreviewLine,
  jupBuildUrl,
  parseJupBuild,
  previewHasFeeText,
  routePlanIsDirect,
  type RunSnap,
} from "../lib/owner-buy";
import { previewOwnerBuy } from "../lib/owner-buy-flow";
import { resetRuntimeConfigForTests } from "../lib/runtime-config";
import { USDC_MAINNET_MINT } from "../lib/universe";
import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const PL_FEE = "Automatyczny zakup: 0,1% kupowanej kwoty + koszt sieci Solana (maks. 0,10 USD).";
const EN_FEE = "Automatic purchase: 0.1% of the amount bought + Solana network cost (max. 0.10 USD).";
const OWNER = "Owner111111111111111111111111111111111111111";
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const ANDURIL = SAMPLE_BY_NAME.Anduril;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const ANTH = SAMPLE_BY_NAME.Anthropic;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const PROGRAM = new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF");

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function readJson(rel: string): Record<string, unknown> {
  return JSON.parse(source(rel)) as Record<string, unknown>;
}

function legEntry(runIndex: number, leg: number, mint: string, feeUsdc: bigint | undefined): HistoryEntry {
  const mints = ["", "", ""];
  const amounts = [BigInt(0), BigInt(0), BigInt(0)];
  mints[leg] = mint;
  amounts[leg] = BigInt(1_000_000);
  return {
    runIndex,
    origin: "auto",
    mints,
    amounts,
    usdcEach: BigInt(1_000_000),
    feeUsdc,
    signature: `sig-${runIndex}-${leg}`,
    slot: leg + 1,
    ts: 1_700_000_000 + leg,
    source: "event",
    priceKnown: false,
  };
}

function snap(over: Partial<RunSnap> = {}): RunSnap {
  return {
    hasRun: true,
    runIndex: BigInt(3),
    runStatus: 1,
    runOrigin: 2,
    runOpenTs: BigInt(1_000),
    runMints: [SPACEX, ANTH, OPENAI],
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 50,
    ...over,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("confirmation copy is the exact fee sentence in both catalogs", () => {
  assert.equal(translate("pl", "settings.autoWeeklyFeeTerms"), PL_FEE);
  assert.equal(translate("en", "settings.autoWeeklyFeeTerms"), EN_FEE);
  assert.equal(translate("pl", "settings.serviceFee"), PL_FEE);
  assert.equal(translate("en", "settings.serviceFee"), EN_FEE);
  assert.equal(translate("pl", "deposit.feeHint"), PL_FEE);
  assert.equal(translate("en", "deposit.feeHint"), EN_FEE);
  const dialog = source("../components/SettingsView.tsx");
  const start = dialog.indexOf('role="dialog"');
  const region = dialog.slice(start, start + 1600);
  assert.match(region, /settings\.autoWeeklyFeeTerms/);
  assert.equal(region.includes("settings.serviceFee"), false);
  assert.equal(dialog.includes('t("settings.serviceFee")'), false);
  assert.equal(dialog.includes('t("deposit.feeHint")'), false);
  const confirm = source("../components/FeeTermsConfirm.tsx");
  assert.match(confirm, /settings\.autoWeeklyFeeTerms/);
  assert.match(confirm, /role="region"/);
  assert.equal(confirm.includes('role="dialog"'), false);
  assert.equal(confirm.includes("fixed inset-0"), false);
  assert.equal(confirm.split("<button").length, 2);
  const layout = source("../app/layout.tsx");
  assert.match(layout, /<FeeTermsConfirm \/>/);
  const overview = source("../components/OverviewView.tsx");
  assert.equal(overview.includes("feeConsentRequired"), false);
  const settings = source("../components/SettingsView.tsx");
  assert.equal(settings.includes("feeConsentRequired"), false);
  assert.match(settings, /disabled=\{chainBusy && !autoBuy\.enabled\}/);
});

test("enable and an enabling run carry the v2 fee line; other actions do not", () => {
  const base = { domain: "predca.app", address: OWNER, nonce: "nonce-1", nowMs: NOW };
  const enable = buildSiwsKeeperMessage({ ...base, action: "enable" });
  assert.match(enable, /action:enable\nfees:v2 0\.1% \+ network cost\n/);
  assert.match(enable, /Version: 1/);
  assert.equal(enable.includes(FEE_TERMS_V2_LINE), true);
  const enablingRun = buildSiwsKeeperMessage({ ...base, action: "run", feeTerms: true });
  assert.match(enablingRun, /action:run\nfees:v2 0\.1% \+ network cost\n/);
  assert.match(enablingRun, /Version: 1/);
  for (const action of ["run", "disable", "status", "prefs", "register"]) {
    const message = buildSiwsKeeperMessage({ ...base, action });
    assert.match(message, new RegExp(`action:${action}\\n\\nURI:`));
    assert.equal(message.includes(FEE_TERMS_V2_LINE), false, action);
    assert.match(message, /Version: 1/);
  }
});

test("posted keeper bodies do not grant v2 consent, and status copies the fee fields", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  const previousLocation = (globalThis as { location?: { hostname: string } }).location;
  const previousKeeper = process.env.NEXT_PUBLIC_KEEPER_URL;
  const previousApi = process.env.NEXT_PUBLIC_DCA_API_URL;
  delete process.env.NEXT_PUBLIC_KEEPER_URL;
  delete process.env.NEXT_PUBLIC_DCA_API_URL;
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { hostname: "predca.app" },
  });
  const posted: { url: string; body: Record<string, unknown>; message: string }[] = [];
  let statusShape: "snake" | "camel-null" | "rejected" = "snake";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("config.json")) {
      return jsonResponse({ dcaApiUrl: "", keeperUrl: "" });
    }
    if (url.includes("/nonce")) {
      return jsonResponse({ ok: true, owner: OWNER, nonce: "nonce-fee", expiresAt: 1, ttlS: 300 });
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const message = typeof body.message === "string" ? body.message : "";
      posted.push({ url, body, message });
      if (url.endsWith("/status")) {
        const session = {
          ok: true,
          owner: OWNER,
          enabled: true,
          sessionToken: "synthetic-session-token",
          sessionExpiresAt: Math.floor(Date.now() / 1000) + 3600,
          rpcUrl: "https://secret.example/should-not-copy",
        };
        if (statusShape === "snake") {
          return jsonResponse({
            ...session,
            fee_terms_version: "v2",
            fee_consent_required: true,
          });
        }
        if (statusShape === "camel-null") {
          return jsonResponse({
            ...session,
            feeTermsVersion: null,
            feeConsentRequired: false,
          });
        }
        return jsonResponse({ ...session, feeTermsVersion: "v1", feeConsentRequired: "yes" });
      }
      return jsonResponse({ ok: true, enabled: true });
    }
    return jsonResponse({ ok: true });
  }) as typeof fetch;
  resetRuntimeConfigForTests();
  clearStatusAuthCache();
  const sign = async (bytes: Uint8Array) => {
    assert.equal(new TextDecoder().decode(bytes).includes("fee_terms_version"), false);
    return Uint8Array.of(9);
  };
  try {
    const enabled = await keeperEnable(OWNER, false, sign);
    assert.equal(enabled.ok, true);
    const ranOn = await keeperRun(false, OWNER, sign, { enablesAuto: true });
    assert.equal(ranOn.ok, true);
    const ranOff = await keeperRun(false, OWNER, sign);
    assert.equal(ranOff.ok, true);
    const disabled = await keeperDisable(OWNER, sign);
    assert.equal(disabled.ok, true);
    assert.equal(await keeperRegister(OWNER, sign), true);
    assert.equal((await keeperPushPrefs({ exclusions: ["OpenAI"] }, OWNER, sign)).ok, true);
    const enablePost = posted.find((row) => row.url.endsWith("/enable"));
    const runPosts = posted.filter((row) => row.url.endsWith("/run"));
    assert.ok(enablePost);
    assert.match(enablePost.message, /action:enable\nfees:v2 0\.1% \+ network cost\n/);
    assert.match(enablePost.message, /Version: 1/);
    assert.equal("fee_terms_version" in enablePost.body, false);
    assert.equal("feeTermsVersion" in enablePost.body, false);
    assert.equal(runPosts.length, 2);
    assert.match(runPosts[0].message, /action:run\nfees:v2 0\.1% \+ network cost\n/);
    assert.equal(runPosts[1].message.includes(FEE_TERMS_V2_LINE), false);
    for (const row of posted) {
      assert.equal("fee_terms_version" in row.body, false);
      assert.equal("feeTermsVersion" in row.body, false);
    }
    clearStatusAuthCache();
    const snake = await keeperLoginStatus(OWNER, sign);
    assert.equal(snake.ok, true);
    assert.equal(snake.feeTermsVersion, "v2");
    assert.equal(snake.feeConsentRequired, true);
    assert.equal("rpcUrl" in snake, false);
    const statusPost = posted.find((row) => row.url.endsWith("/status"));
    assert.ok(statusPost);
    assert.equal(statusPost.message.includes(FEE_TERMS_V2_LINE), false);
    assert.match(statusPost.message, /Version: 1/);
    clearStatusAuthCache();
    statusShape = "camel-null";
    const cleared = await keeperLoginStatus(OWNER, sign);
    assert.equal(cleared.feeTermsVersion, null);
    assert.equal(cleared.feeConsentRequired, false);
    clearStatusAuthCache();
    statusShape = "rejected";
    const rejected = await keeperLoginStatus(OWNER, sign);
    assert.equal(rejected.feeTermsVersion, undefined);
    assert.equal(rejected.feeConsentRequired, undefined);
  } finally {
    resetRuntimeConfigForTests();
    clearStatusAuthCache();
    globalThis.fetch = previousFetch;
    if (previousKeeper === undefined) delete process.env.NEXT_PUBLIC_KEEPER_URL;
    else process.env.NEXT_PUBLIC_KEEPER_URL = previousKeeper;
    if (previousApi === undefined) delete process.env.NEXT_PUBLIC_DCA_API_URL;
    else process.env.NEXT_PUBLIC_DCA_API_URL = previousApi;
    if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
    else globalThis.window = previousWindow;
    if (previousLocation === undefined) delete (globalThis as { location?: { hostname: string } }).location;
    else Object.defineProperty(globalThis, "location", { configurable: true, value: previousLocation });
  }
});

test("consent prompt is one step, and acceptFeeTerms signs enable", () => {
  assert.equal(showFeeConsentPrompt(true, true), true);
  assert.equal(showFeeConsentPrompt(true, false), false);
  assert.equal(showFeeConsentPrompt(false, true), false);
  assert.equal(showFeeConsentPrompt(false, false), false);
  const hook = source("../lib/hooks/useAutoWeeklyBuy.tsx");
  const accept = hook.slice(hook.indexOf("const acceptFeeTerms"), hook.indexOf("const loginStatus"));
  assert.match(accept, /keeperEnable\(owner, false, sign\)/);
  assert.match(accept, /setFeeConsentRequired\(false\)/);
  assert.match(accept, /setFeeTermsVersion\("v2"\)/);
  assert.equal(accept.includes("keeperRun"), false);
  assert.equal(accept.includes("startCycle"), false);
  const confirm = source("../components/FeeTermsConfirm.tsx");
  assert.match(confirm, /showFeeConsentPrompt\(autoBuy\.enabled, autoBuy\.feeConsentRequired\)/);
  assert.match(confirm, /autoBuy\.acceptFeeTerms\(\)/);
});

test("history row shows the summed event fee and hides an unknown fee", () => {
  const owner = Keypair.generate().publicKey;
  const folded = foldBuyLegEntries([
    legEntry(4, 0, ANTH, BigInt(1_000_000)),
    legEntry(4, 1, OPENAI, BigInt(333_333)),
    legEntry(4, 2, SPACEX, BigInt(1)),
  ]);
  assert.equal(folded.length, 1);
  assert.equal(folded[0].feeUsdc, BigInt(1_333_334));
  const view = entryToRunRecord(folded[0], owner);
  assert.equal(view.feeUsdc, BigInt(1_333_334));
  const usd = feeUsdFromRaw(view.feeUsdc);
  assert.equal(usd, 1.333334);
  const fee = formatFeeAmount(usd ?? 0);
  assert.ok(fee);
  const label = historyFeeLabel(usd, (key, vars) => translate("pl", key, vars));
  assert.equal(label, translate("pl", "history.fee", { fee }));
  assert.match(label ?? "", /^opłata .+ USD$/);
  const unknown: HistoryEntry = {
    ...legEntry(9, 0, ANTH, undefined),
    mints: [ANTH, OPENAI, SPACEX],
    amounts: [BigInt(1), BigInt(1), BigInt(1)],
  };
  delete unknown.feeUsdc;
  const bare = entryToRunRecord(unknown, owner);
  assert.equal(bare.feeUsdc, undefined);
  assert.equal(feeUsdFromRaw(bare.feeUsdc), undefined);
  assert.equal(historyFeeLabel(feeUsdFromRaw(bare.feeUsdc), (key) => key), null);
  assert.equal(historyFeeLabel(0, (key) => key), null);
  assert.equal(historyFeeLabel(feeUsdFromRaw(BigInt(0)), (key) => key), null);
  const history = source("../components/HistoryView.tsx");
  assert.match(history, /feeUsdFromRaw/);
  assert.match(history, /feeUsdForRun/);
});

test("manual buy preview keeps the 1% transfer sentence and omits the 0.1% commission", () => {
  const line = buyPreviewLine({
    mint: ANTH,
    leg: 0,
    usdcRaw: BigInt(1_000_000),
    outAmount: BigInt(2_000_000),
    minOut: BigInt(1_900_000),
    multiplier: 1,
    usdPrice: 1,
    networkFeeLamports: 5000,
    ataRentLamports: 0,
    locale: "pl",
  });
  assert.equal(line.feeText, FEE_DISCLOSURE_PL);
  assert.equal(previewHasFeeText(line, "pl"), true);
  assert.equal(line.feeText.includes("0,1%"), false);
  assert.equal(line.feeText.includes("0.1%"), false);
  const english = buyPreviewLine({
    mint: ANTH,
    leg: 0,
    usdcRaw: BigInt(1_000_000),
    outAmount: BigInt(2_000_000),
    minOut: BigInt(1_900_000),
    multiplier: 1,
    usdPrice: 1,
    networkFeeLamports: 5000,
    ataRentLamports: 0,
    locale: "en",
  });
  assert.equal(english.feeText, FEE_DISCLOSURE_EN);
  assert.equal(previewHasFeeText(english, "en"), true);
  assert.equal(english.feeText.includes("0.1%"), false);
  const disclosures = source("../lib/disclosures.ts");
  assert.match(disclosures, /1% opłaty przy każdym transferze/);
  assert.match(disclosures, /1% fee on every transfer/);
});

test("one direct pool and two direct pools pass; a USDC → SPCXx → SPACEX hop is prepared", async () => {
  const recorded = readJson("./fixtures/jup-v2-kalshi-route.json");
  assert.equal("transactionVersion" in recorded, false);
  const kalshi = String(recorded.outputMint);
  assert.throws(
    () => parseJupBuild(recorded, { outputMint: kalshi, amount: BigInt(1_000_000) }),
    (err: unknown) => err instanceof Error && "code" in err && (err as { code: string }).code === "jupiter",
  );
  const onePool: Record<string, unknown> = { ...recorded, transactionVersion: 0 };
  assert.equal(routePlanIsDirect(onePool.routePlan, kalshi), true);
  const parsedOne = parseJupBuild(onePool, { outputMint: kalshi, amount: BigInt(1_000_000) });
  assert.equal(parsedOne.programId, JUPITER_V6);
  assert.equal(parsedOne.outAmount, BigInt(1_131_932));
  const two = readJson("./fixtures/jup-v2-anduril-two-pool.json");
  assert.equal(Array.isArray(two.routePlan) && two.routePlan.length, 2);
  assert.equal(routePlanIsDirect(two.routePlan, ANDURIL), true);
  const parsedTwo = parseJupBuild(two, { outputMint: ANDURIL, amount: BigInt(1_000_000) });
  assert.equal(parsedTwo.inAmount, BigInt(1_000_000));
  assert.equal(parsedTwo.otherAmountThreshold, BigInt(1_990_000));
  const hop = readJson("./fixtures/jup-v2-spacex-hop.json");
  assert.equal(routePlanIsDirect(hop.routePlan, SPACEX), false);
  const owner = Keypair.generate().publicKey;
  const userConfig = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const config = Keypair.generate().publicKey;
  const keeper = Keypair.generate().publicKey;
  const configData = new Uint8Array(117);
  configData.set(PROGRAM_CONFIG_DISC, 0);
  configData.set(keeper.toBytes(), 40);
  const methods: string[] = [];
  let signed = 0;
  const result = await previewOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId: PROGRAM,
    card: snap({ legsDone: 0b110, runMints: [SPACEX, ANTH, OPENAI] }),
    requestedMints: [SPACEX, ANTH, OPENAI],
    mode: "retry",
    locale: "pl",
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      methods.push((init?.method ?? "GET").toUpperCase());
      assert.equal(init?.body, undefined);
      assert.equal(new URL(String(input)).searchParams.get("useSharedAccounts"), null);
      return jsonResponse(hop);
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 100, logs: [] }),
    signAll: async () => {
      signed += 1;
      throw new Error("preview must not sign");
    },
    ataExists: { [SPACEX]: true },
    loadAccounts: async (addresses) =>
      addresses.map((address) =>
        address === config.toBase58() ? { owner: PROGRAM.toBase58(), data: configData } : null,
      ),
  });
  assert.equal(result.ok, true, result.message ?? "");
  assert.equal(result.prepared?.legs.length, 1);
  assert.equal(result.prepared?.legs[0]?.mint, SPACEX);
  assert.equal(result.fetches.length, 1);
  assert.deepEqual(methods, ["GET"]);
  assert.match(result.fetches[0], /^https:\/\/api\.jup\.ag\/swap\/v2\/build\?/);
  assert.equal(result.message, null);
  assert.equal(signed, 0);
  const tx = result.prepared?.legs[0]?.tx;
  assert.ok(tx);
  const ixs = TransactionMessage.decompile(tx.message).instructions;
  const buy = ixs.find((ix) => ix.programId.equals(PROGRAM));
  assert.ok(buy);
  assert.equal(buy.keys.some((key) => key.pubkey.equals(vault)), true);
  assert.equal(ixs.some((ix) => ix.programId.equals(new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))), false);
});

test("v2 build rejects a bad version, a bad mint, and an unknown discriminator", () => {
  const base = readJson("./fixtures/jup-v2-anduril-two-pool.json");
  const expect = { outputMint: ANDURIL, amount: BigInt(1_000_000) };
  for (const version of [0, "0"]) {
    const parsed = parseJupBuild({ ...base, transactionVersion: version }, expect);
    assert.equal(parsed.outputMint, ANDURIL);
  }
  for (const version of [1, "1", null, 2, false]) {
    assert.throws(
      () => parseJupBuild({ ...base, transactionVersion: version }, expect),
      (err: unknown) => err instanceof Error && (err as { code?: string }).code === "jupiter" && err.message === PRICE_UNAVAILABLE_PL,
    );
  }
  const missing = { ...base };
  delete missing.transactionVersion;
  assert.throws(
    () => parseJupBuild(missing, expect),
    (err: unknown) => (err as { code?: string }).code === "jupiter",
  );
  assert.throws(
    () => parseJupBuild({ ...base, outputMint: SPACEX }, expect),
    (err: unknown) => (err as { code?: string }).code === "mint",
  );
  assert.throws(
    () => parseJupBuild({ ...base, inputMint: SPACEX }, expect),
    (err: unknown) => (err as { code?: string }).code === "mint",
  );
  assert.throws(
    () => parseJupBuild({ ...base, inAmount: "999" }, expect),
    (err: unknown) => (err as { code?: string }).code === "amount",
  );
  const swap = base.swapInstruction as { programId: string; accounts: unknown; data: string };
  const unknown = Buffer.alloc(24);
  unknown.set([1, 2, 3, 4, 5, 6, 7, 8], 0);
  assert.throws(
    () =>
      parseJupBuild(
        { ...base, swapInstruction: { ...swap, data: unknown.toString("base64") } },
        expect,
      ),
    (err: unknown) => (err as { code?: string }).code === "route",
  );
});

test("an oversized manual buy steps maxAccounts 40 then 32 then 24", async () => {
  const owner = Keypair.generate().publicKey;
  const userConfig = Keypair.generate().publicKey;
  const urls: string[] = [];
  const methods: string[] = [];
  function accounts(count: number) {
    const rows = [];
    for (let i = 0; i < count; i++) {
      rows.push({
        pubkey: i === 1 ? owner.toBase58() : Keypair.generate().publicKey.toBase58(),
        isSigner: i === 0,
        isWritable: i < 4,
      });
    }
    return rows;
  }
  const result = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig,
    vault: owner,
    programId: PROGRAM,
    card: snap({ hasRun: false, runMints: [ANTH, OPENAI, SPACEX] }),
    requestedMints: [ANTH, OPENAI, SPACEX],
    manualLegRaw: BigInt(1_000_000),
    now: () => 8_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      methods.push((init?.method ?? "GET").toUpperCase());
      assert.equal(init?.body, undefined);
      const params = new URL(url).searchParams;
      const cap = params.get("maxAccounts");
      const mint = params.get("outputMint") ?? ANTH;
      assert.equal(params.get("transactionVersion"), "0");
      assert.equal(params.get("dynamicSwap"), "false");
      assert.equal(params.get("taker"), userConfig.toBase58());
      assert.equal(params.get("wrapAndUnwrapSol"), "false");
      assert.equal(params.get("onlyDirectRoutes"), null);
      assert.equal(params.get("platformFeeBps"), null);
      assert.equal(params.get("feeAccount"), null);
      const data = Buffer.alloc(24);
      data.set([187, 100, 250, 204, 49, 196, 175, 20], 0);
      return jsonResponse({
        inputMint: USDC_MAINNET_MINT,
        outputMint: mint,
        inAmount: "1000000",
        outAmount: "1000",
        otherAmountThreshold: "900",
        transactionVersion: 0,
        routePlan: [{ swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint: mint }, bps: 10000 }],
        swapInstruction: {
          programId: JUPITER_V6,
          accounts: accounts(cap === "24" ? 8 : 64),
          data: data.toString("base64"),
        },
        addressesByLookupTableAddress: {},
      });
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 100, logs: [] }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(result.ok, true, result.message ?? "");
  assert.equal(urls.length, 9);
  assert.deepEqual(methods, Array(9).fill("GET"));
  assert.equal(urls.every((url) => url.startsWith("https://api.jup.ag/swap/v2/build?")), true);
  for (const mint of [ANTH, OPENAI, SPACEX]) {
    const caps = urls
      .filter((url) => new URL(url).searchParams.get("outputMint") === mint)
      .map((url) => new URL(url).searchParams.get("maxAccounts"));
    assert.deepEqual(caps, ["40", "32", "24"]);
  }
  assert.equal(result.prepared?.legs.length, 3);
});

test("jupBuildUrl is one v2 GET shape and production sources do not call swap/v1", () => {
  const taker = Keypair.generate().publicKey.toBase58();
  const destination = Keypair.generate().publicKey.toBase58();
  const url = jupBuildUrl({
    outputMint: ANDURIL,
    amount: BigInt(1_000_000),
    slippageBps: 50,
    maxAccounts: 32,
    taker,
    destinationTokenAccount: destination,
  });
  const params = new URL(url).searchParams;
  assert.match(url, /^https:\/\/api\.jup\.ag\/swap\/v2\/build\?/);
  assert.equal(params.get("inputMint"), USDC_MAINNET_MINT);
  assert.equal(params.get("outputMint"), ANDURIL);
  assert.equal(params.get("amount"), "1000000");
  assert.equal(params.get("slippageBps"), "50");
  assert.equal(params.get("maxAccounts"), "32");
  assert.equal(params.get("taker"), taker);
  assert.equal(params.get("destinationTokenAccount"), destination);
  assert.equal(params.get("wrapAndUnwrapSol"), "false");
  assert.equal(params.get("transactionVersion"), "0");
  assert.equal(params.get("dynamicSwap"), "false");
  assert.equal(params.get("onlyDirectRoutes"), null);
  assert.equal(params.get("platformFeeBps"), null);
  assert.equal(params.get("feeAccount"), null);
  assert.equal(url.includes("api-key"), false);
  assert.equal(url.includes("swap/v1"), false);
  const files: string[] = [];
  function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const path = `${dir}/${name}`;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|mjs|js|md)$/.test(name)) files.push(path);
    }
  }
  walk(new URL("../lib", import.meta.url).pathname);
  walk(new URL("../components", import.meta.url).pathname);
  walk(new URL("../app", import.meta.url).pathname);
  files.push(new URL("../README.md", import.meta.url).pathname);
  for (const file of files) {
    assert.equal(readFileSync(file, "utf8").includes("swap/v1"), false, file);
  }
});
