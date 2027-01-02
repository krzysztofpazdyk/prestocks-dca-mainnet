/**
 * Manual buy accepts a connected Jupiter route of at most 3 hops.
 * Offline fixtures. Synthetic keys only. No network and no transaction.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ataFor } from "../lib/ata";
import { PROGRAM_CONFIG_DISC } from "../lib/beta-limits";
import { PRICE_UNAVAILABLE_PL } from "../lib/disclosures";
import { translate } from "../lib/i18n";
import {
  JUPITER_V6,
  MAX_TX_ACCOUNTS,
  assembleOwnerBuy,
  parseJupBuild,
  transactionAccountCount,
  validateBuyRoute,
  type JupAccount,
} from "../lib/owner-buy";
import { keeperFromProgramConfig, previewOwnerBuy } from "../lib/owner-buy-flow";
import { USDC_MAINNET_MINT } from "../lib/universe";
import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const SOL = "So11111111111111111111111111111111111111112";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_PROGRAM = TOKEN_PROGRAM_ID.toBase58();
const SYSTEM = "11111111111111111111111111111111";
const PROGRAM = new PublicKey("4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF");
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const ANTH = SAMPLE_BY_NAME.Anthropic;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const NO_DIRECT = translate("pl", "mainnet.noDirectRoute");
const ROUTE_V2 = Uint8Array.from([187, 100, 250, 204, 49, 196, 175, 20, 1, 2, 3, 4]);
const SHARED_V2 = Uint8Array.from([209, 152, 83, 147, 124, 254, 216, 233, 1, 0, 0, 0]);

type View = { owner: string; data: Uint8Array } | null;

function key(): string {
  return Keypair.generate().publicKey.toBase58();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function hop(from: string, to: string) {
  return { swapInfo: { inputMint: from, outputMint: to }, percent: 100 };
}

function configData(keeper: PublicKey): Uint8Array {
  const data = new Uint8Array(117);
  data.set(PROGRAM_CONFIG_DISC, 0);
  data.set(keeper.toBytes(), 40);
  return data;
}

function tokenData(authority: PublicKey, extra?: { delegate?: PublicKey; closeAuthority?: PublicKey }): Uint8Array {
  const data = Buffer.alloc(165);
  data.set(authority.toBytes(), 32);
  if (extra?.delegate) {
    data.writeUInt32LE(1, 72);
    data.set(extra.delegate.toBytes(), 76);
  }
  if (extra?.closeAuthority) {
    data.writeUInt32LE(1, 129);
    data.set(extra.closeAuthority.toBytes(), 133);
  }
  return data;
}

function tokenView(authority: PublicKey, extra?: { delegate?: PublicKey; closeAuthority?: PublicKey }): View {
  return { owner: TOKEN_PROGRAM, data: tokenData(authority, extra) };
}

function ataOf(mint: string, owner: PublicKey): string {
  return getAssociatedTokenAddressSync(new PublicKey(mint), owner, true, TOKEN_PROGRAM_ID).toBase58();
}

type Party = {
  owner: PublicKey;
  userConfig: PublicKey;
  vault: PublicKey;
  config: PublicKey;
  keeper: PublicKey;
  pool: PublicKey;
};

function parties(): Party {
  return {
    owner: Keypair.generate().publicKey,
    userConfig: Keypair.generate().publicKey,
    vault: Keypair.generate().publicKey,
    config: Keypair.generate().publicKey,
    keeper: Keypair.generate().publicKey,
    pool: Keypair.generate().publicKey,
  };
}

function routeAccounts(source: string, dest: string, extra: JupAccount[] = []): JupAccount[] {
  return [
    { pubkey: key(), isSigner: false, isWritable: false },
    { pubkey: source, isSigner: false, isWritable: true },
    { pubkey: dest, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    { pubkey: JUPITER_V6, isSigner: false, isWritable: false },
    ...extra,
  ];
}

function sharedAccounts(authority: string, source: string, intermediate: string, dest: string): JupAccount[] {
  return [
    { pubkey: authority, isSigner: false, isWritable: true },
    { pubkey: key(), isSigner: false, isWritable: false },
    { pubkey: source, isSigner: false, isWritable: true },
    { pubkey: intermediate, isSigner: false, isWritable: true },
    { pubkey: key(), isSigner: false, isWritable: false },
    { pubkey: dest, isSigner: false, isWritable: true },
  ];
}

function buildBody(args: {
  mint: string;
  plan: unknown;
  accounts: JupAccount[];
  data?: Uint8Array;
  setup?: unknown;
  cleanup?: unknown;
  other?: unknown;
  outputMint?: string;
  tables?: Record<string, string[]>;
}): Record<string, unknown> {
  return {
    inputMint: USDC_MAINNET_MINT,
    outputMint: args.outputMint ?? args.mint,
    inAmount: "1000000",
    outAmount: "1000",
    otherAmountThreshold: "900",
    transactionVersion: 0,
    routePlan: args.plan,
    swapInstruction: {
      programId: JUPITER_V6,
      accounts: args.accounts,
      data: Buffer.from(args.data ?? ROUTE_V2).toString("base64"),
    },
    setupInstructions: args.setup ?? [],
    cleanupInstruction: args.cleanup === undefined ? null : args.cleanup,
    otherInstructions: args.other ?? [],
    addressesByLookupTableAddress: args.tables ?? {},
  };
}

function accountsFor(group: Party, rows: Record<string, View> = {}) {
  const configBytes = configData(group.keeper);
  return async (addresses: readonly string[]): Promise<View[]> =>
    addresses.map((address) => {
      if (address === group.config.toBase58()) return { owner: PROGRAM.toBase58(), data: configBytes };
      return Object.prototype.hasOwnProperty.call(rows, address) ? rows[address] : null;
    });
}

async function buy(args: {
  group?: Party;
  mint?: string;
  respond: (url: URL, index: number) => Response;
  load?: boolean | ((addresses: readonly string[]) => Promise<readonly View[]>);
  ataExists?: boolean;
  onSimulate?: () => void;
}) {
  const group = args.group ?? parties();
  const mint = args.mint ?? SPACEX;
  const urls: URL[] = [];
  let signed = 0;
  let lookups = 0;
  const result = await previewOwnerBuy({
    owner: group.owner,
    config: group.config,
    userConfig: group.userConfig,
    vault: group.vault,
    programId: PROGRAM,
    card: {
      hasRun: true,
      runIndex: BigInt(1),
      runStatus: 1,
      runOrigin: 2,
      runOpenTs: BigInt(0),
      runMints: [mint, ANTH, OPENAI],
      legsDone: 0b110,
      weeklyBudget: BigInt(3_000_000),
      maxSlippageBps: 50,
    },
    requestedMints: [mint, ANTH, OPENAI],
    mode: "retry",
    manualLegRaw: BigInt(1_000_000),
    locale: "pl",
    now: () => 5_000,
    sleep: async () => {},
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url);
      return args.respond(url, urls.length);
    }) as typeof fetch,
    blockhash: async () => new PublicKey(new Uint8Array(32)).toBase58(),
    simulate: async () => {
      args.onSimulate?.();
      return { err: null, units: 100, logs: [] };
    },
    signAll: async (txs: VersionedTransaction[]) => {
      signed += txs.length;
      return txs;
    },
    ataExists: { [mint]: args.ataExists !== false, [ANTH]: true, [OPENAI]: true },
    loadAccounts:
      args.load === false
        ? undefined
        : typeof args.load === "function"
          ? async (addresses) => {
              lookups += 1;
              return args.load === false || typeof args.load !== "function" ? [] : args.load(addresses);
            }
          : async (addresses) => {
              lookups += 1;
              return accountsFor(group)(addresses);
            },
  });
  return { result, urls, signed, lookups, group, mint };
}

function twoHop(mint: string) {
  return [hop(USDC_MAINNET_MINT, SOL), hop(SOL, mint)];
}

test("validateBuyRoute counts the longest path and keeps parallel pools at one hop", () => {
  const two = validateBuyRoute(twoHop(SPACEX), SPACEX);
  assert.equal(two.ok, true);
  if (two.ok) {
    assert.equal(two.direct, false);
    assert.equal(two.hops, 2);
  }
  const split = validateBuyRoute(
    [hop(USDC_MAINNET_MINT, SPACEX), hop(USDC_MAINNET_MINT, SOL), hop(SOL, SPACEX)],
    SPACEX,
  );
  assert.equal(split.ok, true);
  if (split.ok) {
    assert.equal(split.direct, false);
    assert.equal(split.hops, 2);
  }
  const parallel = validateBuyRoute(
    [hop(USDC_MAINNET_MINT, SPACEX), hop(USDC_MAINNET_MINT, SPACEX)],
    SPACEX,
  );
  assert.equal(parallel.ok, true);
  if (parallel.ok) {
    assert.equal(parallel.direct, true);
    assert.equal(parallel.hops, 1);
  }
  const three = validateBuyRoute(
    [hop(USDC_MAINNET_MINT, USDT), hop(USDT, SOL), hop(SOL, SPACEX)],
    SPACEX,
  );
  assert.equal(three.ok, true);
  if (three.ok) assert.equal(three.hops, 3);
  const bridge = key();
  const four = validateBuyRoute(
    [hop(USDC_MAINNET_MINT, USDT), hop(USDT, SOL), hop(SOL, bridge), hop(bridge, SPACEX)],
    SPACEX,
  );
  assert.equal(four.ok, false);
  if (!four.ok) assert.equal(four.reason, "bad_jupiter_ix");
  const wrong = validateBuyRoute([hop(USDC_MAINNET_MINT, SOL), hop(SOL, ANTH)], SPACEX);
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.reason, "mint");
});

test("an indirect 2-hop manual buy with a DEX account is prepared and not signed", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const pool = group.pool.toBase58();
  const seen = await buy({
    group,
    respond: (url) => {
      assert.equal(url.searchParams.get("useSharedAccounts"), null);
      assert.equal(url.searchParams.get("dynamicSwap"), "false");
      assert.equal(url.searchParams.get("transactionVersion"), "0");
      assert.equal(url.searchParams.get("maxAccounts"), "40");
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(source, takerOut, [{ pubkey: pool, isSigner: false, isWritable: true }]),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(seen.result.ok, true, seen.result.message ?? "");
  assert.equal(seen.signed, 0);
  assert.equal(seen.urls.length, 1);
  assert.equal(seen.lookups, 1);
  const tx = seen.result.prepared?.legs[0]?.tx;
  assert.ok(tx);
  const ixs = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: [] }).instructions;
  assert.equal(ixs.some((ix) => ix.programId.toBase58() === ATA_PROGRAM), false);
  const buyIx = ixs.find((ix) => ix.programId.equals(PROGRAM));
  assert.ok(buyIx);
  assert.equal(buyIx.keys.some((row) => row.pubkey.equals(group.vault)), true);
  assert.equal(buyIx.keys.some((row) => row.pubkey.equals(ataFor(group.owner, SPACEX))), true);
  assert.equal(buyIx.keys.some((row) => row.pubkey.toBase58() === source), false);
  assert.equal(Buffer.from(buyIx.data).readBigUInt64LE(113), BigInt(1_000_000));
});

test("a 3-hop route is prepared and a 4-hop route is rejected before signing", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const mid = key();
  const prepared = await buy({
    group,
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: [hop(USDC_MAINNET_MINT, USDT), hop(USDT, SOL), hop(SOL, SPACEX)],
          accounts: routeAccounts(source, takerOut, [{ pubkey: mid, isSigner: false, isWritable: true }]),
        }),
      ),
    load: accountsFor(group, { [mid]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(prepared.result.ok, true, prepared.result.message ?? "");
  assert.equal(prepared.signed, 0);
  assert.equal(prepared.urls.length, 1);

  const rejected = await buy({
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: [hop(USDC_MAINNET_MINT, USDT), hop(USDT, SOL), hop(SOL, mid), hop(mid, SPACEX)],
          accounts: routeAccounts(source, takerOut),
        }),
      ),
  });
  assert.equal(rejected.result.prepared, null);
  assert.equal(rejected.signed, 0);
  assert.equal(rejected.urls.length, 1);
  assert.equal(rejected.result.message, PRICE_UNAVAILABLE_PL);
});

test("a route that ends on the wrong mint is rejected before signing", async () => {
  const other = key();
  const source = key();
  const takerOut = key();
  const responseMint = await buy({
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          outputMint: other,
          plan: [hop(USDC_MAINNET_MINT, other)],
          accounts: routeAccounts(source, takerOut),
        }),
      ),
  });
  assert.equal(responseMint.result.prepared, null);
  assert.equal(responseMint.signed, 0);
  assert.equal(responseMint.urls.length, 1);
  assert.notEqual(responseMint.result.message, NO_DIRECT);

  const stepMint = await buy({
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: [hop(USDC_MAINNET_MINT, SOL), hop(SOL, other)],
          accounts: routeAccounts(source, takerOut),
        }),
      ),
  });
  assert.equal(stepMint.result.prepared, null);
  assert.equal(stepMint.signed, 0);
  assert.equal(stepMint.urls.length, 1);
  assert.equal(stepMint.result.message, PRICE_UNAVAILABLE_PL);
});

test("an indirect setup that is not an ATA instruction is rejected before signing", async () => {
  const seen = await buy({
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(key(), key()),
          setup: [{ programId: SYSTEM, accounts: [{ pubkey: key(), isSigner: false, isWritable: true }] }],
        }),
      ),
  });
  assert.equal(seen.result.prepared, null);
  assert.equal(seen.signed, 0);
  assert.equal(seen.urls.length, 1);
  assert.equal(seen.lookups, 0);
  assert.equal(seen.result.message, NO_DIRECT);
  assert.equal(seen.result.preview[0]?.skipReason, NO_DIRECT);
});

test("indirect routes reject taker, user, vault, and keeper token accounts before signing", async () => {
  const controllers = ["taker", "user", "vault", "keeper"] as const;
  for (const name of controllers) {
    const group = parties();
    const held = key();
    const controller =
      name === "taker" ? group.userConfig : name === "user" ? group.owner : name === "vault" ? group.vault : group.keeper;
    const seen = await buy({
      group,
      respond: () =>
        jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(key(), key(), [{ pubkey: held, isSigner: false, isWritable: true }]),
          }),
        ),
      load: accountsFor(group, { [held]: tokenView(controller) }),
    });
    assert.equal(seen.result.prepared, null, name);
    assert.equal(seen.signed, 0, name);
    assert.equal(seen.urls.length, 1, name);
    assert.equal(seen.result.message, NO_DIRECT, name);
  }

  const group = parties();
  const delegated = key();
  const byDelegate = await buy({
    group,
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(key(), key(), [{ pubkey: delegated, isSigner: false, isWritable: true }]),
        }),
      ),
    load: accountsFor(group, { [delegated]: tokenView(Keypair.generate().publicKey, { delegate: group.owner }) }),
  });
  assert.equal(byDelegate.result.message, NO_DIRECT);
  assert.equal(byDelegate.signed, 0);

  const closed = key();
  const byClose = await buy({
    group,
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(key(), key(), [{ pubkey: closed, isSigner: false, isWritable: true }]),
        }),
      ),
    load: accountsFor(group, {
      [closed]: tokenView(Keypair.generate().publicKey, { closeAuthority: group.keeper }),
    }),
  });
  assert.equal(byClose.result.message, NO_DIRECT);

  const userWsol = ataOf(SOL, group.owner);
  const uninitialized = await buy({
    group,
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(key(), key(), [{ pubkey: userWsol, isSigner: false, isWritable: true }]),
        }),
      ),
    load: accountsFor(group),
  });
  assert.equal(uninitialized.result.message, NO_DIRECT);
  assert.equal(uninitialized.signed, 0);
  assert.equal(uninitialized.urls.length, 1);
});

test("a taker intermediate ATA is replaced by one shared-account request", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const wsol = ataOf(SOL, group.userConfig);
  const pool = group.pool.toBase58();
  const authority = key();
  const good = await buy({
    group,
    respond: (_url, index) => {
      if (index === 1) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          data: SHARED_V2,
          accounts: sharedAccounts(authority, source, pool, takerOut),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(good.result.ok, true, good.result.message ?? "");
  assert.equal(good.signed, 0);
  assert.equal(good.urls.length, 2);
  assert.equal(good.urls[0]?.searchParams.get("useSharedAccounts"), null);
  assert.equal(good.urls[1]?.searchParams.get("useSharedAccounts"), "true");
  assert.equal(good.urls[1]?.searchParams.get("maxAccounts"), "40");
  const tx = good.result.prepared?.legs[0]?.tx;
  assert.ok(tx);
  const buyIx = TransactionMessage.decompile(tx.message).instructions.find((ix) => ix.programId.equals(PROGRAM));
  assert.ok(buyIx);
  assert.equal(buyIx.keys.some((row) => row.pubkey.equals(group.vault)), true);
  assert.equal(buyIx.keys.some((row) => row.pubkey.toBase58() === wsol), false);

  const unsafe = await buy({
    group,
    respond: (_url, index) => {
      if (index === 1) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          data: SHARED_V2,
          accounts: sharedAccounts(authority, source, pool, takerOut),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(group.keeper) }),
  });
  assert.equal(unsafe.result.ok, false);
  assert.equal(unsafe.result.prepared, null);
  assert.equal(unsafe.signed, 0);
  assert.equal(unsafe.result.message, NO_DIRECT);
  assert.equal(unsafe.urls.length, 2);
  assert.equal(unsafe.urls[1]?.searchParams.get("useSharedAccounts"), "true");
  assert.equal(unsafe.urls.some((url) => url.searchParams.get("maxAccounts") === "32"), false);
});

test("no route keeps the existing error; oversized indirect routes follow 40, 32, 24", async () => {
  const empty = await buy({
    respond: () => jsonResponse(buildBody({ mint: SPACEX, plan: [], accounts: routeAccounts(key(), key()) })),
  });
  assert.equal(empty.result.message, NO_DIRECT);
  assert.equal(empty.signed, 0);
  assert.equal(empty.urls.length, 1);

  const missing = await buy({
    respond: () => jsonResponse({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }, 400),
  });
  assert.equal(missing.result.message, NO_DIRECT);
  assert.equal(missing.urls.length, 1);
  assert.equal(missing.signed, 0);

  const group = parties();
  const source = key();
  const takerOut = key();
  const loaded: string[] = [];
  const extras: JupAccount[] = [];
  for (let i = 0; i < 60; i++) {
    const pubkey = key();
    loaded.push(pubkey);
    extras.push({ pubkey, isSigner: false, isWritable: false });
  }
  const alt = key();
  const fat = buildBody({
    mint: SPACEX,
    plan: twoHop(SPACEX),
    accounts: routeAccounts(source, takerOut, extras),
    tables: { [alt]: loaded },
  });
  const oversized = await buy({
    group,
    respond: (url) => {
      assert.equal(url.searchParams.get("useSharedAccounts"), null);
      return jsonResponse(fat);
    },
  });
  assert.equal(oversized.result.prepared, null);
  assert.equal(oversized.signed, 0);
  assert.deepEqual(
    oversized.urls.map((url) => url.searchParams.get("maxAccounts")),
    ["40", "32", "24"],
  );
  assert.match(oversized.result.message ?? "", /za duża/);

  const parsed = parseJupBuild(fat, { outputMint: SPACEX, amount: BigInt(1_000_000) });
  const tx = assembleOwnerBuy({
    owner: group.owner,
    config: group.config,
    userConfig: group.userConfig,
    vault: group.vault,
    programId: PROGRAM,
    build: parsed,
    runIndex: BigInt(0),
    leg: 0,
    mints: [SPACEX, ANTH, OPENAI],
    recentBlockhash: new PublicKey(new Uint8Array(32)).toBase58(),
    cuLimit: 200_000,
    createAta: false,
    outputMint: SPACEX,
    amount: BigInt(1_000_000),
  });
  assert.ok(transactionAccountCount(tx) > MAX_TX_ACCOUNTS);
  assert.ok(tx.serialize().length <= 1232);
});

test("a shared-account size retry keeps useSharedAccounts and a direct buy does not read accounts", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const wsol = ataOf(SOL, group.userConfig);
  const pool = group.pool.toBase58();
  const authority = key();
  const loaded: string[] = [];
  const extras: JupAccount[] = [];
  for (let i = 0; i < 60; i++) {
    const pubkey = key();
    loaded.push(pubkey);
    extras.push({ pubkey, isSigner: false, isWritable: false });
  }
  const alt = key();
  const shrunk = await buy({
    group,
    respond: (url) => {
      const cap = url.searchParams.get("maxAccounts");
      const shared = url.searchParams.get("useSharedAccounts") === "true";
      if (!shared) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      if (cap === "40") {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            data: SHARED_V2,
            accounts: [...sharedAccounts(authority, source, pool, takerOut), ...extras],
            tables: { [alt]: loaded },
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          data: SHARED_V2,
          accounts: sharedAccounts(authority, source, pool, takerOut),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(shrunk.result.ok, true, shrunk.result.message ?? "");
  assert.equal(shrunk.signed, 0);
  assert.deepEqual(
    shrunk.urls.map((url) => [url.searchParams.get("maxAccounts"), url.searchParams.get("useSharedAccounts")]),
    [
      ["40", null],
      ["40", "true"],
      ["32", "true"],
    ],
  );

  let looked = 0;
  const direct = await buy({
    respond: (url) => {
      assert.equal(url.searchParams.get("useSharedAccounts"), null);
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: [hop(USDC_MAINNET_MINT, SPACEX), hop(USDC_MAINNET_MINT, SPACEX)],
          accounts: routeAccounts(key(), key()),
          setup: [{ programId: "setup-should-not-land" }],
          cleanup: { programId: "cleanup-should-not-land" },
        }),
      );
    },
    load: async () => {
      looked += 1;
      throw new Error("direct route must not read accounts");
    },
  });
  assert.equal(direct.result.ok, true, direct.result.message ?? "");
  assert.equal(looked, 0);
  assert.equal(direct.urls.length, 1);
});

test("indirect extra instructions are rejected and a shared 400 steps down", async () => {
  const extras = [
    buildBody({
      mint: SPACEX,
      plan: twoHop(SPACEX),
      accounts: routeAccounts(key(), key()),
      cleanup: { programId: SYSTEM },
    }),
    buildBody({
      mint: SPACEX,
      plan: twoHop(SPACEX),
      accounts: routeAccounts(key(), key()),
      other: [{ programId: SYSTEM }],
    }),
  ];
  const tipped = buildBody({
    mint: SPACEX,
    plan: twoHop(SPACEX),
    accounts: routeAccounts(key(), key()),
  });
  tipped.tipInstruction = { programId: SYSTEM };
  extras.push(tipped);
  for (const body of extras) {
    const seen = await buy({
      respond: () => jsonResponse(body),
    });
    assert.equal(seen.result.prepared, null);
    assert.equal(seen.signed, 0);
    assert.equal(seen.urls.length, 1);
    assert.equal(seen.result.message, PRICE_UNAVAILABLE_PL);
  }

  const group = parties();
  const source = key();
  const takerOut = key();
  const wsol = ataOf(SOL, group.userConfig);
  const pool = group.pool.toBase58();
  const stepped = await buy({
    group,
    respond: (url) => {
      const shared = url.searchParams.get("useSharedAccounts") === "true";
      const cap = url.searchParams.get("maxAccounts");
      if (!shared) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      if (cap === "40") {
        return jsonResponse({ error: "Simple AMMs are not supported with shared accounts" }, 400);
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          data: SHARED_V2,
          accounts: sharedAccounts(key(), source, pool, takerOut),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(stepped.result.ok, true, stepped.result.message ?? "");
  assert.equal(stepped.signed, 0);
  assert.deepEqual(
    stepped.urls.map((url) => [url.searchParams.get("maxAccounts"), url.searchParams.get("useSharedAccounts")]),
    [
      ["40", null],
      ["40", "true"],
      ["32", "true"],
    ],
  );
});

test("a missing account lookup rejects an indirect route before signing", async () => {
  const bad = new Uint8Array(117);
  assert.equal(keeperFromProgramConfig(bad), null);
  assert.equal(keeperFromProgramConfig(configData(Keypair.generate().publicKey))?.toBase58().length, 44);
  const seen = await buy({
    respond: () =>
      jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: twoHop(SPACEX),
          accounts: routeAccounts(key(), key(), [{ pubkey: key(), isSigner: false, isWritable: true }]),
        }),
      ),
    load: false,
  });
  assert.equal(seen.result.prepared, null);
  assert.equal(seen.signed, 0);
  assert.equal(seen.urls.length, 1);
  assert.match(seen.result.message ?? "", /RPC/);
});

function directPlan() {
  return [hop(USDC_MAINNET_MINT, SPACEX)];
}

test("a direct shared-account alternative with a leftover taker account is rejected before signing", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const wsol = ataOf(SOL, group.userConfig);
  let sims = 0;
  const dirty = await buy({
    group,
    onSimulate: () => {
      sims += 1;
    },
    respond: (url) => {
      const shared = url.searchParams.get("useSharedAccounts") === "true";
      if (!shared) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: directPlan(),
          accounts: routeAccounts(key(), key(), [{ pubkey: wsol, isSigner: false, isWritable: true }]),
        }),
      );
    },
  });
  assert.equal(dirty.result.ok, false);
  assert.equal(dirty.result.prepared, null);
  assert.equal(dirty.result.message, NO_DIRECT);
  assert.equal(dirty.signed, 0);
  assert.equal(sims, 0);
  assert.equal(dirty.lookups, 0);
  assert.equal(dirty.urls.length, 2);
  assert.equal(dirty.urls[0]?.searchParams.get("useSharedAccounts"), null);
  assert.equal(dirty.urls[1]?.searchParams.get("useSharedAccounts"), "true");
  assert.equal(dirty.urls.some((url) => url.searchParams.get("maxAccounts") !== "40"), false);

  let looked = 0;
  const clean = await buy({
    group,
    respond: (url) => {
      const shared = url.searchParams.get("useSharedAccounts") === "true";
      if (!shared) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: directPlan(),
          accounts: routeAccounts(key(), key()),
        }),
      );
    },
    load: async () => {
      looked += 1;
      throw new Error("direct alternative must not read accounts");
    },
  });
  assert.equal(clean.result.ok, true, clean.result.message ?? "");
  assert.equal(clean.result.prepared?.legs.length, 1);
  assert.equal(clean.signed, 0);
  assert.equal(looked, 0);
  assert.equal(clean.urls.length, 2);
  assert.equal(clean.urls[1]?.searchParams.get("useSharedAccounts"), "true");
});

test("a shared size retry that returns a direct route with a taker account is rejected", async () => {
  const group = parties();
  const source = key();
  const takerOut = key();
  const wsol = ataOf(SOL, group.userConfig);
  const pool = group.pool.toBase58();
  const authority = key();
  const loaded: string[] = [];
  const extras: JupAccount[] = [];
  for (let i = 0; i < 60; i++) {
    const pubkey = key();
    loaded.push(pubkey);
    extras.push({ pubkey, isSigner: false, isWritable: false });
  }
  const alt = key();
  let sims = 0;
  const retry = await buy({
    group,
    onSimulate: () => {
      sims += 1;
    },
    respond: (url) => {
      const cap = url.searchParams.get("maxAccounts");
      const shared = url.searchParams.get("useSharedAccounts") === "true";
      if (!shared) {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            accounts: routeAccounts(source, takerOut, [{ pubkey: wsol, isSigner: false, isWritable: true }]),
          }),
        );
      }
      if (cap === "40") {
        return jsonResponse(
          buildBody({
            mint: SPACEX,
            plan: twoHop(SPACEX),
            data: SHARED_V2,
            accounts: [...sharedAccounts(authority, source, pool, takerOut), ...extras],
            tables: { [alt]: loaded },
          }),
        );
      }
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: directPlan(),
          accounts: routeAccounts(key(), key(), [{ pubkey: wsol, isSigner: false, isWritable: true }]),
        }),
      );
    },
    load: accountsFor(group, { [pool]: tokenView(Keypair.generate().publicKey) }),
  });
  assert.equal(retry.result.ok, false);
  assert.equal(retry.result.prepared, null);
  assert.equal(retry.result.message, NO_DIRECT);
  assert.equal(retry.signed, 0);
  assert.equal(sims, 0);
  assert.deepEqual(
    retry.urls.map((url) => [url.searchParams.get("maxAccounts"), url.searchParams.get("useSharedAccounts")]),
    [
      ["40", null],
      ["40", "true"],
      ["32", "true"],
    ],
  );

  const buyer = parties();
  const takerWsol = ataOf(SOL, buyer.userConfig);
  let looked = 0;
  const initial = await buy({
    group: buyer,
    respond: (url) => {
      assert.equal(url.searchParams.get("useSharedAccounts"), null);
      return jsonResponse(
        buildBody({
          mint: SPACEX,
          plan: directPlan(),
          accounts: routeAccounts(key(), key(), [{ pubkey: takerWsol, isSigner: false, isWritable: true }]),
        }),
      );
    },
    load: async () => {
      looked += 1;
      throw new Error("direct route must not read accounts");
    },
  });
  assert.equal(initial.result.ok, true, initial.result.message ?? "");
  assert.equal(looked, 0);
  assert.equal(initial.urls.length, 1);
  assert.equal(initial.signed, 0);
});
