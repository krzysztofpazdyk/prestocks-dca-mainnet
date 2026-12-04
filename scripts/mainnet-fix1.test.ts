/**
 * noir 6.0.0 mainnet fixes. Offline. Fetch and RPC are mocked.
 * No devnet or mainnet transaction is sent.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { foldBuyLegEntries, entriesFromLogs } from "../lib/history-events";
import type { HistoryEntry } from "../lib/history-entry";
import { applyMintUiMultipliers, emptyJupPrices } from "../lib/jup-prices";
import { guardMainnetBuy, openManualRetry } from "../lib/mainnet-buy-guard";
import { proposeMainnetTrio } from "../lib/exclude-flags";
import { mapBuyError, type RunSnap } from "../lib/owner-buy";
import { JUPITER_V6 } from "../lib/owner-buy";
import { previewOwnerBuy, signPreparedOwnerBuy } from "../lib/owner-buy-flow";
import { MOCK_USDC_MINT, PREDCA_ERROR_PL, usdcMintHint, usdcMintOrNull } from "../lib/predca";
import { saveRankSession, parseRankSession, rankPrefsKey } from "../lib/ranking";
import { tokenAtaRentLamports, TOKEN_2022_ATA_SPACE } from "../lib/rent-quote";
import { uiMultiplierFromMintAccount } from "../lib/scaled-ui";
import { friendlyAutoBuyError } from "../lib/auto-buy-error";
import { translate } from "../lib/i18n";
import { USDC_MAINNET_MINT, type RankResult } from "../lib/universe";

import { APP_VERSION } from "../lib/app-version";
import { bitmapWithBit, emptyExcludeBitmap } from "../lib/mainnet-ix";
import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20]);
const BUY_LEG_DISC = Uint8Array.from([145, 168, 142, 201, 54, 25, 100, 188]);
const ANTH = SAMPLE_BY_NAME.Anthropic;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const KALSHI = SAMPLE_BY_NAME.Kalshi;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function swapData(): string {
  const data = Buffer.alloc(24);
  Buffer.from(ROUTE_V2).copy(data, 0);
  return data.toString("base64");
}

function accounts(count: number): { pubkey: string; isSigner: boolean; isWritable: boolean }[] {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      pubkey: Keypair.generate().publicKey.toBase58(),
      isSigner: i === 0,
      isWritable: i < 4,
    });
  }
  return rows;
}

function buildBody(outputMint: string, count = 12): unknown {
  return {
    inputMint: USDC_MAINNET_MINT,
    outputMint,
    inAmount: "1000000",
    outAmount: "10000000000",
    otherAmountThreshold: "9900000000",
    routePlan: [{ swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint }, percent: 100 }],
    swapInstruction: {
      programId: JUPITER_V6,
      accounts: accounts(count),
      data: swapData(),
    },
    addressesByLookupTableAddress: {},
  };
}

function mintFromJupCall(input: RequestInfo | URL, init?: RequestInit, fallback = ""): string {
  const url = String(input);
  if (url.includes("/swap/v1/swap-instructions")) {
    const sent = JSON.parse(String(init?.body ?? "{}")) as { quoteResponse?: { outputMint?: string } };
    return sent.quoteResponse?.outputMint || fallback;
  }
  return new URL(url).searchParams.get("outputMint") || fallback;
}

function snap(over: Partial<RunSnap> = {}): RunSnap {
  return {
    hasRun: true,
    runIndex: BigInt(3),
    runStatus: 1,
    runOrigin: 2,
    runOpenTs: BigInt(1_000),
    runMints: [KALSHI, OPENAI, SPACEX],
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 40,
    ...over,
  };
}

function prices(names: readonly string[], value: number | null = 2): Record<string, number | null> {
  return Object.fromEntries(names.map((name) => [name, value]));
}

test("mainnet USDC is the canonical mint and devnet keeps the mock hint", () => {
  assert.equal(APP_VERSION, "6.0.6");
  const mainnet = {
    NEXT_PUBLIC_CLUSTER: "mainnet",
    NEXT_PUBLIC_USDC_MINT: MOCK_USDC_MINT,
  };
  assert.equal(usdcMintOrNull(mainnet)?.toBase58(), USDC_MAINNET_MINT);
  assert.equal(usdcMintHint({ NEXT_PUBLIC_CLUSTER: "mainnet" }), USDC_MAINNET_MINT);
  assert.equal(usdcMintOrNull({}), null);
  assert.equal(usdcMintHint({}), MOCK_USDC_MINT);
  assert.equal(
    usdcMintOrNull({ NEXT_PUBLIC_USDC_MINT: MOCK_USDC_MINT })?.toBase58(),
    MOCK_USDC_MINT,
  );
});

test("buy guards reject a missing acknowledgement, a missing price, and an excluded mint", () => {
  const names = ["Anthropic", "OpenAI", "SpaceX"];
  const base = {
    priceSource: "live",
    pricesByName: prices(names),
    excludeBitmap: emptyExcludeBitmap(),
    prefNames: [] as string[],
    requestedNames: names,
    mode: "buy" as const,
    card: null,
  };
  const risk = guardMainnetBuy({ ...base, riskAck: false });
  assert.equal(risk.ok, false);
  if (!risk.ok) {
    assert.equal(risk.reason, "risk");
    assert.match(risk.message, /Rozumiem/);
    assert.equal(/keeper/i.test(risk.message), false);
  }
  const down = guardMainnetBuy({ ...base, riskAck: true, priceSource: "unavailable" });
  assert.equal(down.ok, false);
  if (!down.ok) assert.equal(down.reason, "price");
  const missing = guardMainnetBuy({
    ...base,
    riskAck: true,
    pricesByName: { ...prices(names), OpenAI: null },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.message, "Cena niedostępna");
});

test("Kalshi on-chain flag drops Kalshi from the trio and from a new buy", () => {
  const flags = bitmapWithBit(emptyExcludeBitmap(), 5, true);
  assert.equal(flags[0], 32);
  const ranked = ["Anthropic", "OpenAI", "Kalshi", "Anduril", "SpaceX"];
  const trio = proposeMainnetTrio(ranked, flags, []);
  assert.deepEqual(trio, ["Anthropic", "OpenAI", "Anduril"]);
  assert.equal(trio.includes("Kalshi"), false);
  const blocked = guardMainnetBuy({
    riskAck: true,
    priceSource: "live",
    pricesByName: prices([...ranked, "Neuralink"]),
    excludeBitmap: flags,
    prefNames: [],
    requestedNames: ["Kalshi", "OpenAI", "SpaceX"],
    mode: "buy",
    card: null,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.reason, "excluded");
  const allowed = guardMainnetBuy({
    riskAck: true,
    priceSource: "cache",
    pricesByName: prices(trio),
    excludeBitmap: flags,
    prefNames: [],
    requestedNames: trio,
    mode: "buy",
    card: null,
  });
  assert.equal(allowed.ok, true);
  if (allowed.ok) assert.equal(allowed.names.includes("Kalshi"), false);
});

test("retry uses the open run mints and only the free leg", async () => {
  const card = snap({ legsDone: 0b101, runMints: [KALSHI, OPENAI, SPACEX] });
  assert.equal(openManualRetry(card), true);
  assert.equal(openManualRetry(null), false);
  const gate = guardMainnetBuy({
    riskAck: true,
    priceSource: "live",
    pricesByName: prices(["Kalshi", "OpenAI", "SpaceX", "Anthropic", "Anduril", "Neuralink"]),
    excludeBitmap: emptyExcludeBitmap(),
    prefNames: [],
    requestedNames: ["Anthropic", "Anduril", "Neuralink"],
    mode: "retry",
    card,
  });
  assert.equal(gate.ok, true);
  if (!gate.ok) return;
  assert.deepEqual(gate.mints, [KALSHI, OPENAI, SPACEX]);
  const urls: string[] = [];
  let signed = 0;
  const preview = await previewOwnerBuy({
    owner: Keypair.generate().publicKey,
    config: Keypair.generate().publicKey,
    userConfig: Keypair.generate().publicKey,
    vault: Keypair.generate().publicKey,
    programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
    card,
    requestedMints: gate.mints,
    now: () => 2_000_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      return jsonResponse(buildBody(mintFromJupCall(input, init, OPENAI)));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 100, logs: [] }),
    signAll: async (txs) => {
      signed += txs.length;
      return txs;
    },
    ataExists: { [KALSHI]: true, [OPENAI]: true, [SPACEX]: true },
    mode: "retry",
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.signatures.length, 0);
  assert.equal(signed, 0);
  assert.equal(urls.length, 2);
  assert.equal(urls[0].includes(OPENAI), true);
  assert.equal(urls[0].includes("onlyDirectRoutes=true"), true);
  assert.equal(urls[0].includes(ANTH), false);
  assert.equal(urls[0].includes("/swap/v2/execute"), false);
});

test("a missing ATA shows rent from the RPC helper and an existing ATA shows zero", async () => {
  const rent = await tokenAtaRentLamports({
    getMinimumBalanceForRentExemption: async (space) => {
      assert.equal(space, TOKEN_2022_ATA_SPACE);
      return 191 * 10;
    },
  });
  assert.equal(rent, 1910);
  const owner = Keypair.generate().publicKey;
  const deps = {
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
    card: snap({ hasRun: false, runMints: [ANTH, OPENAI, SPACEX] }),
    requestedMints: [ANTH, OPENAI, SPACEX],
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      return jsonResponse(buildBody(mintFromJupCall(input, init, ANTH), 8));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 80, logs: [] }),
    ataRentLamports: rent,
  };
  const missing = await previewOwnerBuy({
    ...deps,
    ataExists: { [ANTH]: false, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(missing.ok, true, missing.message ?? "");
  const rentLine = missing.preview.find((line) => line.mint === ANTH);
  assert.ok(rentLine);
  assert.ok((rentLine?.ataRentLamports ?? 0) > 0);
  assert.match(rentLine?.feeText ?? "", /1%/);
  const present = await previewOwnerBuy({
    ...deps,
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  });
  assert.equal(present.preview.every((line) => line.ataRentLamports === 0), true);
});

test("preview does not sign, a fresh quote is reused, and a 31s quote is rebuilt", async () => {
  const owner = Keypair.generate().publicKey;
  const urls: string[] = [];
  let clock = 1_000;
  let signed = 0;
  const deps = {
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
    card: snap({ hasRun: false, runMints: [ANTH, OPENAI, SPACEX] }),
    requestedMints: [ANTH, OPENAI, SPACEX],
    now: () => clock,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      return jsonResponse(buildBody(mintFromJupCall(input, init, ANTH)));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => ({ err: null, units: 100, logs: [] }),
    signAll: async (txs: VersionedTransaction[]) => {
      signed += txs.length;
      return txs;
    },
    send: async () => "sig-buy",
    confirm: async () => ({ err: null }),
    ataExists: { [ANTH]: true, [OPENAI]: true, [SPACEX]: true },
  };
  const preview = await previewOwnerBuy(deps);
  assert.equal(preview.signatures.length, 0);
  assert.equal(signed, 0);
  assert.equal(urls.length, 6);
  clock = 1_000 + 29_000;
  const fresh = await signPreparedOwnerBuy(deps, preview.prepared!);
  assert.equal(fresh.ok, true);
  assert.equal(urls.length, 6);
  assert.equal(fresh.signatures.length, 3);
  assert.equal(signed, 3);

  urls.length = 0;
  signed = 0;
  clock = 5_000;
  const again = await previewOwnerBuy(deps);
  clock = 5_000 + 31_000;
  const rebuilt = await signPreparedOwnerBuy(deps, again.prepared!);
  assert.equal(rebuilt.ok, true);
  assert.equal(urls.length, 12);
  assert.equal(rebuilt.signatures[0], "sig-buy");
  assert.equal(signed, 3);
});

test("a buy that does not fit with the ATA confirms the ATA before the leg", async () => {
  const owner = Keypair.generate().publicKey;
  const events: string[] = [];
  let ataSent = false;
  const preview = await previewOwnerBuy({
    owner,
    config: owner,
    userConfig: owner,
    vault: owner,
    programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
    card: snap({ legsDone: 0b011, runMints: [KALSHI, OPENAI, SPACEX] }),
    requestedMints: [KALSHI, OPENAI, SPACEX],
    now: () => 8_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      events.push("fetch");
      // 23 static accounts: the buy with the ATA is 1250 bytes, the buy alone is 1112.
      // Signer flags on the route are cleared, so 22 now fits beside the ATA.
      return jsonResponse(buildBody(mintFromJupCall(input, init, SPACEX), 23));
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => {
      events.push("sim");
      if (!ataSent) return { err: "missing ata", units: null, logs: ["missing ata"] };
      return { err: null, units: 400, logs: [] };
    },
    signAll: async (txs) => {
      events.push(`sign:${txs.length}`);
      return txs;
    },
    send: async () => {
      events.push("send");
      return "unused";
    },
    confirm: async () => ({ err: null }),
    ataExists: { [KALSHI]: true, [OPENAI]: true, [SPACEX]: false },
    ataRentLamports: 1910,
    mode: "retry",
  });
  assert.equal(preview.ok, true, preview.message ?? "");
  assert.equal(preview.prepared?.legs[0]?.ataFirst, true);
  assert.equal(events.includes("sim"), false);
  assert.equal(events.includes("sign:1"), false);
  const signed = await signPreparedOwnerBuy(
    {
      owner,
      config: owner,
      userConfig: owner,
      vault: owner,
      programId: new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF"),
      card: snap({ legsDone: 0b011, runMints: [KALSHI, OPENAI, SPACEX] }),
      requestedMints: [KALSHI, OPENAI, SPACEX],
      now: () => 8_000,
      sleep: async () => {},
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        events.push("fetch");
        return jsonResponse(buildBody(mintFromJupCall(input, init, SPACEX), 23));
      }) as typeof fetch,
      blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
      simulate: async () => {
        events.push("sim");
        if (!ataSent) return { err: "missing ata", units: null, logs: ["missing ata"] };
        return { err: null, units: 400, logs: [] };
      },
      signAll: async (txs) => {
        events.push(`sign:${txs.length}`);
        return txs;
      },
      send: async () => {
        events.push("send");
        const signature = ataSent ? "sig-leg" : "sig-ata";
        ataSent = true;
        return signature;
      },
      confirm: async () => ({ err: null }),
      ataExists: { [KALSHI]: true, [OPENAI]: true, [SPACEX]: false },
    },
    preview.prepared!,
  );
  assert.equal(signed.ok, true, signed.message ?? "");
  assert.equal(events.indexOf("sign:1") < events.indexOf("sim"), true);
  assert.equal(events.filter((item) => item === "sim").length >= 1, true);
  assert.equal(signed.signatures[0], "sig-ata");
  assert.equal(signed.signatures.at(-1), "sig-leg");
});

test("ranking session storage keeps names and drops prices", () => {
  const writes: string[] = [];
  const store = {
    getItem: (key: string) => (key ? writes.at(-1) ?? null : null),
    setItem: (_key: string, value: string) => {
      writes.push(value);
    },
  };
  const rank: RankResult = {
    mode: "hosted_jev",
    sourceLabel: "Jev",
    pipeline: ["prestocks", "jev"],
    top3: [
      {
        name: "OpenAI",
        symbol: "OPENAI",
        mint: OPENAI,
        token_price_usd: 12.5,
        mark_price_usd: 9,
        premium_pct: 4,
        premium_source: "jupiter",
        near_ipo: false,
        score: 80,
        usdPrice: 12.5,
      } as RankResult["top3"][number],
    ],
    scores: [],
    products: [
      {
        name: "OpenAI",
        symbol: "OPENAI",
        mint: OPENAI,
        token_price_usd: 12.5,
        mark_price_usd: null,
        premium_pct: 4,
        premium_source: "jupiter",
        near_ipo: false,
      },
    ],
    fetchedAt: "2026-11-13T18:30:00Z",
  };
  saveRankSession(rank, store);
  assert.equal(writes.length, 1);
  assert.equal(/usdPrice|token_price_usd|premium_pct|mark_price_usd/i.test(writes[0]), false);
  assert.match(writes[0], /OpenAI/);
  assert.equal(rank.top3[0].token_price_usd, 12.5);
  const restored = parseRankSession(writes[0], rankPrefsKey());
  assert.ok(restored);
  assert.equal(restored?.rank.top3[0].name, "OpenAI");
  assert.equal(restored?.rank.top3[0].token_price_usd, undefined);
  const stale = JSON.stringify({
    v: 2,
    rank,
    prefsKey: rankPrefsKey(),
    savedAt: 10,
  });
  const read = parseRankSession(stale, rankPrefsKey());
  assert.equal(JSON.stringify(read?.rank).includes("usdPrice"), false);
  assert.equal(JSON.stringify(read?.rank).includes("token_price_usd"), false);
});

test("BuyLegExecuted folds three legs into one row without a price", () => {
  const owner = Keypair.generate().publicKey;
  const program = new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF");
  const mints = [new PublicKey(KALSHI), new PublicKey(OPENAI), new PublicKey(SPACEX)];
  const rows = mints.map((mint, leg) => {
    const bytes = Buffer.alloc(130);
    Buffer.from(BUY_LEG_DISC).copy(bytes, 0);
    Buffer.from(owner.toBytes()).copy(bytes, 8);
    bytes.writeBigUInt64LE(BigInt(4), 40);
    bytes[48] = leg;
    bytes[49] = 2;
    Buffer.from(mint.toBytes()).copy(bytes, 50);
    bytes.writeBigUInt64LE(BigInt(1_000_000), 82);
    bytes.writeBigUInt64LE(BigInt(5_000_000_000), 90);
    bytes.writeBigUInt64LE(BigInt("4607182418800017408"), 98);
    bytes.writeBigUInt64LE(BigInt(10_000), 106);
    bytes.writeBigInt64LE(BigInt(1_700_000_000 + leg), 114);
    bytes.writeBigUInt64LE(BigInt(90 + leg), 122);
    const logs = [
      `Program ${program.toBase58()} invoke [1]`,
      `Program data: ${bytes.toString("base64")}`,
      `Program ${program.toBase58()} success`,
    ];
    return entriesFromLogs(logs, program, owner.toBase58(), owner.toBase58(), `sig-${leg}`);
  });
  const folded = foldBuyLegEntries(rows.flat());
  assert.equal(folded.length, 1);
  assert.deepEqual(folded[0].mints, [KALSHI, OPENAI, SPACEX]);
  assert.equal(folded[0].priceKnown, false);
  assert.equal(folded[0].prices, undefined);
  assert.equal(folded[0].origin, "manual");
  const dumped = JSON.stringify(folded[0], (_key, value) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  assert.equal(dumped.includes("4607182418800017408"), false);
  const full: HistoryEntry = {
    runIndex: 9,
    origin: "manual",
    mints: [ANTH, OPENAI, SPACEX],
    amounts: [BigInt(1), BigInt(2), BigInt(3)],
    usdcEach: BigInt(1),
    signature: "full",
    slot: 1,
    ts: 1,
    source: "event",
    priceKnown: false,
    priceMissing: true,
  };
  const kept = foldBuyLegEntries([full]);
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0].mints, full.mints);
});

test("a missing Jupiter multiplier is read from the mint account", async () => {
  function mintBytes(multiplier: number, timestamp: bigint, next: number): Uint8Array {
    const data = new Uint8Array(165 + 1 + 4 + 56);
    data[165] = 1;
    const view = new DataView(data.buffer);
    view.setUint16(166, 25, true);
    view.setUint16(168, 56, true);
    view.setFloat64(202, multiplier, true);
    view.setBigUint64(210, timestamp, true);
    view.setFloat64(218, next, true);
    return data;
  }
  assert.equal(uiMultiplierFromMintAccount(new Uint8Array(82), 10), 1);
  assert.equal(uiMultiplierFromMintAccount(mintBytes(10, BigInt(100), 4), 50), 10);
  assert.equal(uiMultiplierFromMintAccount(mintBytes(10, BigInt(100), 4), 100), 4);
  const bare = new Uint8Array(166);
  bare[165] = 1;
  assert.equal(uiMultiplierFromMintAccount(bare, 10), 1);

  const prices = emptyJupPrices(1);
  prices.quotes.OpenAI = {
    ...prices.quotes.OpenAI,
    scaledUiFromJupiter: true,
    uiMultiplier: 7,
  };
  const seen: string[] = [];
  const overlaid = await applyMintUiMultipliers(
    prices,
    async (mint) => {
      seen.push(mint);
      if (mint === KALSHI) return mintBytes(10, BigInt(0), 3);
      return null;
    },
    20,
  );
  assert.equal(seen.includes(OPENAI), false);
  assert.equal(overlaid.quotes.OpenAI.uiMultiplier, 7);
  assert.equal(overlaid.quotes.Kalshi.uiMultiplier, 3);
  assert.equal(prices.quotes.Kalshi.uiMultiplier, 1);
});

test("program errors 6016-6023 have Polish and English sentences", () => {
  for (let code = 6016; code <= 6023; code++) {
    const pl = translate("pl", `auto.error.predca.${code}`);
    const en = translate("en", `auto.error.predca.${code}`);
    assert.equal(pl, PREDCA_ERROR_PL[code]);
    assert.equal(friendlyAutoBuyError(`Error Number: ${code}.`, "pl"), pl);
    assert.equal(/keeper/i.test(pl), false, String(code));
    assert.equal(/keeper/i.test(en), false, String(code));
  }
  const program = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
  const ours = (code: number, name: string, hex: string) => ({
    logs: [
      `Program ${program} invoke [1]`,
      `Program log: AnchorError thrown in programs/predca-mainnet/src/instructions/buy_leg.rs:1. Error Code: ${name}. Error Number: ${code}.`,
      `Program ${program} failed: custom program error: ${hex}`,
    ],
  });
  assert.match(mapBuyError(ours(6022, "MintNotAllowed", "0x1786")), /PreStocks/);
  assert.equal(
    mapBuyError(ours(6023, "RunExpired", "0x1787"), "en"),
    "This purchase was replaced by another purchase. Refresh the card.",
  );
  assert.equal(/\d/.test(mapBuyError(ours(6023, "RunExpired", "0x1787"), "en")), false);
  assert.match(mapBuyError(ours(6015, "SlippageExceeded", "0x177f")), /Cena zmieniła się/);
  assert.equal(translate("pl", "auto.error.predca.6004").startsWith("Ten numer zakupu jest zajęty"), true);
});

test("the buy button, the retry button, and the hook share one guard", () => {
  const hook = readFileSync(new URL("../lib/hooks/usePredca.ts", import.meta.url), "utf8");
  const submit = hook.slice(
    hook.indexOf("async function submitMainnetBuy"),
    hook.indexOf("async function signMainnetBuy"),
  );
  const sign = hook.slice(hook.indexOf("async function signMainnetBuy"));
  assert.ok(submit.indexOf("guardMainnetBuy") < submit.indexOf("previewOwnerBuy"));
  assert.equal(submit.includes("signPreparedOwnerBuy"), false);
  assert.equal(submit.includes("signAll"), false);
  assert.ok(sign.includes("guardMainnetBuy"));
  assert.ok(sign.includes("signPreparedOwnerBuy"));
  assert.match(hook, /return usdcMintHint\(\)/);
  assert.match(hook, /foldBuyLegEntries\(eventEntries\)/);
  const panels = readFileSync(new URL("../components/MainnetPanels.tsx", import.meta.url), "utf8");
  assert.equal(panels.includes("picked.slice(0, 3)"), false);
  assert.match(panels, /openManualRetry/);
  assert.match(panels, /mainnet\.sign/);
  assert.match(panels, /simulateBuy\(snap\.runMints, "retry"\)/);
  const overview = readFileSync(new URL("../components/OverviewView.tsx", import.meta.url), "utf8");
  assert.match(overview, /proposeMainnetTrio/);
  assert.equal(/keeper/i.test(translate("pl", "mainnet.sign") + translate("en", "mainnet.sign")), false);
});
