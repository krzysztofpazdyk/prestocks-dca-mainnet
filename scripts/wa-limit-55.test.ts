/**
 * W-A front: daily budget instruction, mint list, price-limit alert, deposits.
 * Offline. No devnet or mainnet transaction is sent.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Keypair, PublicKey, SystemProgram, TransactionMessage } from "@solana/web3.js";
import { APP_VERSION } from "../lib/app-version";
import { skipReasonText } from "../lib/auto-run-result";
import { guardMainnetBuy } from "../lib/mainnet-buy-guard";
import {
  bitmapWithBit,
  EMPTY_MINT_LIST_RENT,
  emptyExcludeBitmap,
  INITIALIZE_USER_DISC,
  setDailyBudgetInstruction,
  setExclusionsInstruction,
  SET_DAILY_BUDGET_DISC,
} from "../lib/mainnet-ix";
import { showAdminPanel } from "../lib/mint-admin";
import {
  decodeMintList,
  mainnetRentLamports,
  MINT_LIST_DISC,
  MINT_LIST_ENTRY_LEN,
  mintListPda,
} from "../lib/mint-list";
import { translate } from "../lib/i18n";
import { parsePriceLimits } from "../lib/keeper-client";
import { MAINNET_USER_CONFIG_LEN } from "../lib/mainnet-card";
import { assembleOwnerBuy, JUPITER_V6, parseJupBuild } from "../lib/owner-buy";
import { priceLimitAlert, warsawTime } from "../lib/price-limit";
import {
  batchesOf,
  isRecoverablePriceRef,
  PRICE_REF_DATA_LEN,
  PRICE_REF_RENT_LAMPORTS,
  PRICE_REF_STALE_DAYS,
  priceRefPda,
} from "../lib/price-ref";
import { PREDCA_MAINNET_PROGRAM } from "../lib/program-ids";
import { PRICE_REF_RENT_LAMPORTS as QUOTE_RENT } from "../lib/rent-quote";
import { packTokenMetadataMint } from "../lib/token-metadata";
import {
  activeTokens,
  isActiveMint,
  loadTokenRegistry,
  resetTokenRegistry,
  walletTokens,
  type RegistryConnection,
} from "../lib/token-registry";
import { USDC_MAINNET_MINT } from "../lib/universe";

const ROOT = new URL("..", import.meta.url).pathname;
const DAY = 24 * 60 * 60;

function read(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function discOf(rel: string, name: string): number[] {
  const idl = JSON.parse(read(rel)) as {
    instructions: { name: string; discriminator: number[] }[];
  };
  const ix = idl.instructions.find((row) => row.name === name);
  assert.ok(ix, name);
  return ix.discriminator;
}

test("version is 6.0.6 and the daily budget instruction matches the mainnet IDL", () => {
  assert.equal(APP_VERSION, "6.0.6");
  assert.deepEqual(discOf("../idl/predca.json", "initialize_user"), discOf("../idl/predca-mainnet.json", "initialize_user"));
  assert.deepEqual([...INITIALIZE_USER_DISC], discOf("../idl/predca-mainnet.json", "initialize_user"));
  assert.deepEqual([...SET_DAILY_BUDGET_DISC], [234, 84, 236, 73, 66, 3, 94, 52]);
  assert.deepEqual(discOf("../idl/predca-mainnet.json", "set_daily_budget"), [234, 84, 236, 73, 66, 3, 94, 52]);
  const owner = Keypair.generate().publicKey;
  const user = Keypair.generate().publicKey;
  const program = new PublicKey(PREDCA_MAINNET_PROGRAM);
  const ix = setDailyBudgetInstruction(program, owner, user, BigInt(3_000_000));
  assert.deepEqual([...ix.data.subarray(0, 8)], [234, 84, 236, 73, 66, 3, 94, 52]);
  assert.equal(ix.data.readBigUInt64LE(8), BigInt(3_000_000));
  assert.equal(ix.keys.length, 2);
  assert.equal(ix.keys[0].pubkey.toBase58(), owner.toBase58());
  assert.equal(ix.keys[0].isSigner, true);
  assert.equal(ix.keys[0].isWritable, false);
  assert.equal(ix.keys[1].pubkey.toBase58(), user.toBase58());
  assert.equal(ix.keys[1].isWritable, true);
  assert.equal(MAINNET_USER_CONFIG_LEN, 314);
  assert.equal(PRICE_REF_DATA_LEN, 89);
  assert.equal(PRICE_REF_RENT_LAMPORTS, 1_102_360);
  assert.equal(QUOTE_RENT, 1_102_360);
  assert.equal(EMPTY_MINT_LIST_RENT, 716_280);
  assert.equal(mainnetRentLamports(13), 716_280);
});

test("owner_buy_leg appends mint list, price ref, and the system program", () => {
  const owner = Keypair.generate().publicKey;
  const vault = Keypair.generate().publicKey;
  const config = Keypair.generate().publicKey;
  const userConfig = Keypair.generate().publicKey;
  const programId = new PublicKey(PREDCA_MAINNET_PROGRAM);
  const mint = Keypair.generate().publicKey.toBase58();
  const route = Buffer.alloc(24);
  route.set([187, 100, 250, 204, 49, 196, 175, 20], 0);
  const source = Keypair.generate().publicKey;
  const build = parseJupBuild(
    {
      inputMint: USDC_MAINNET_MINT,
      outputMint: mint,
      inAmount: "1000000",
      outAmount: "10000000000",
      otherAmountThreshold: "9900000000",
      routePlan: [{ swapInfo: { inputMint: USDC_MAINNET_MINT, outputMint: mint }, percent: 100 }],
      swapInstruction: {
        programId: JUPITER_V6,
        accounts: [
          { pubkey: Keypair.generate().publicKey.toBase58(), isSigner: true, isWritable: true },
          { pubkey: source.toBase58(), isSigner: false, isWritable: true },
          { pubkey: Keypair.generate().publicKey.toBase58(), isSigner: false, isWritable: true },
        ],
        data: route.toString("base64"),
      },
      addressesByLookupTableAddress: {},
      transactionVersion: 0,
    },
    { outputMint: mint, amount: BigInt(1_000_000) },
  );
  const tx = assembleOwnerBuy({
    owner,
    config,
    userConfig,
    vault,
    programId,
    build,
    runIndex: BigInt(4),
    leg: 1,
    mints: [Keypair.generate().publicKey.toBase58(), mint, Keypair.generate().publicKey.toBase58()],
    recentBlockhash: new PublicKey(new Uint8Array(32).fill(1)).toBase58(),
    cuLimit: 1200,
    createAta: false,
    outputMint: mint,
  });
  const ix = TransactionMessage.decompile(tx.message).instructions.at(-1);
  assert.ok(ix);
  assert.equal(ix.keys[3].pubkey.toBase58(), vault.toBase58());
  assert.equal(ix.keys[4].pubkey.toBase58(), mintListPda(programId).toBase58());
  assert.equal(ix.keys[4].isWritable, false);
  assert.equal(
    ix.keys[5].pubkey.toBase58(),
    priceRefPda(owner, new PublicKey(mint), programId)[0].toBase58(),
  );
  assert.equal(ix.keys[5].isWritable, true);
  assert.equal(ix.keys[6].pubkey.toBase58(), SystemProgram.programId.toBase58());
  assert.equal(ix.keys[8].pubkey.toBase58(), vault.toBase58());
});

function packList(entries: { mint: PublicKey; active: boolean }[]): Uint8Array {
  const data = Buffer.alloc(13 + entries.length * MINT_LIST_ENTRY_LEN);
  Buffer.from(MINT_LIST_DISC).copy(data, 0);
  data[8] = 1;
  data.writeUInt32LE(entries.length, 9);
  let off = 13;
  for (const entry of entries) {
    Buffer.from(entry.mint.toBytes()).copy(data, off);
    data[off + 32] = entry.active ? 1 : 0;
    off += MINT_LIST_ENTRY_LEN;
  }
  return data;
}

test("mint list decode and a retired mint cannot be bought by hand", async () => {
  const empty = decodeMintList(packList([]));
  assert.equal(empty?.entries.length, 0);
  const gone = Keypair.generate().publicKey;
  const kept = [0, 1, 2].map(() => Keypair.generate().publicKey);
  const decoded = decodeMintList(packList([
    { mint: gone, active: false },
    ...kept.map((mint) => ({ mint, active: true })),
  ]));
  assert.equal(decoded?.entries[0].active, false);
  assert.equal(decoded?.entries.length, 4);
  resetTokenRegistry();
  const { installTokenRegistry } = await import("../lib/token-registry");
  installTokenRegistry([
    { mint: gone.toBase58(), index: 0, active: false, name: "Retired", symbol: "RET", image: null, externalUrl: null },
    ...kept.map((mint, index) => ({
      mint: mint.toBase58(),
      index: index + 1,
      active: true,
      name: `Live${index}`,
      symbol: `L${index}`,
      image: null,
      externalUrl: null,
    })),
  ]);
  const blocked = guardMainnetBuy({
    riskAck: true,
    priceSource: "live",
    pricesByName: { Retired: 1, Live0: 1, Live1: 1, Live2: 1 },
    excludeBitmap: emptyExcludeBitmap(),
    prefNames: [],
    requestedNames: ["Retired", "Live0", "Live1"],
    mode: "buy",
    card: null,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.reason, "inactive");
    assert.equal(blocked.message, translate("pl", "mainnet.buy.inactive"));
  }
  assert.equal(isActiveMint(gone.toBase58()), false);
  assert.equal(walletTokens().some((token) => token.mint === gone.toBase58()), true);
  assert.equal(activeTokens().some((token) => token.mint === gone.toBase58()), false);
  resetTokenRegistry();
});

test("a mocked mint list becomes tokens with metadata names and images", async () => {
  resetTokenRegistry();
  const entries: { mint: PublicKey; active: boolean }[] = [];
  for (let n = 1; n <= 13; n++) {
    entries.push({ mint: new PublicKey(Buffer.alloc(32, n)), active: n !== 13 });
  }
  const accounts = entries.map((entry, index) => ({
    data: packTokenMetadataMint({
      name: `Name${index} PreStocks`,
      symbol: `S${index}`,
      uri: `https://prestocks.com/metadata/n${index}.json`,
    }),
  }));
  const connection: RegistryConnection = {
    async getAccountInfo() {
      return { data: packList(entries) };
    },
    async getMultipleAccountsInfo() {
      return accounts;
    },
  };
  const registry = await loadTokenRegistry(connection, {
    fresh: true,
    now: 1_700_000_000_000,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ image: "https://prestocks.com/metadata/img.png", external_url: "https://prestocks.com/products" }), {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(registry.status, "ready");
  assert.equal(registry.tokens.length, 13);
  assert.equal(registry.tokens[0].name, "Name0");
  assert.equal(registry.tokens[0].image, "https://prestocks.com/metadata/img.png");
  assert.equal(registry.tokens[12].active, false);
  assert.equal(walletTokens().length, 13);
  assert.equal(activeTokens().length, 12);
  assert.equal(isActiveMint(entries[12].mint.toBase58()), false);
  resetTokenRegistry();
});

test("the tenth token sets exclusion bit 9", () => {
  const bitmap = bitmapWithBit(emptyExcludeBitmap(), 9, true);
  assert.equal(bitmap[1], 2);
  const owner = Keypair.generate().publicKey;
  const user = Keypair.generate().publicKey;
  const ix = setExclusionsInstruction(new PublicKey(PREDCA_MAINNET_PROGRAM), owner, user, bitmap);
  assert.equal(ix.data[9], 2);
  assert.equal(ix.keys[0].isSigner, true);
  assert.equal(ix.keys[1].isWritable, true);
});

test("recover deposits selects 30 days plus one second, not 29 days", () => {
  const now = 2_000_000_000;
  const mint = "mint";
  const list = [{ mint, active: true, index: 0 }];
  const bitmap = emptyExcludeBitmap();
  assert.equal(PRICE_REF_STALE_DAYS, 30);
  assert.equal(isRecoverablePriceRef(mint, now - 30 * DAY - 1, list, bitmap, now), true);
  assert.equal(isRecoverablePriceRef(mint, now - 29 * DAY, list, bitmap, now), false);
  assert.equal(isRecoverablePriceRef(mint, now - 30 * DAY, list, bitmap, now), true);
  assert.equal(isRecoverablePriceRef("gone", now, [], bitmap, now), true);
  assert.equal(isRecoverablePriceRef(mint, now, [{ mint, active: false, index: 0 }], bitmap, now), true);
  const excluded = bitmapWithBit(bitmap, 0, true);
  assert.equal(isRecoverablePriceRef(mint, now, list, excluded, now), true);
  const rows = Array.from({ length: 17 }, (_, index) => index);
  const batches = batchesOf(rows);
  assert.deepEqual(batches.map((batch) => batch.length), [8, 8, 1]);
});

test("price limit alert uses Warsaw time and disappears when the entry is cleared", () => {
  const ts = 1_700_000_000;
  const entry = { attemptPriceE9: "1550000000", refPriceE9: "1000000000", ts };
  const pl = priceLimitAlert({ token: "Crusoe", entry, locale: "pl" });
  const en = priceLimitAlert({ token: "Crusoe", entry, locale: "en" });
  assert.ok(pl && en);
  assert.match(pl.lead, /Zakup Crusoe wstrzymany przez limit ceny/);
  assert.match(pl.rest, /1\.55 USD/);
  assert.match(pl.rest, /55%/);
  assert.match(pl.rest, /1 USD/);
  assert.match(pl.rest, /limit \+55%/);
  assert.match(en.lead, /Crusoe purchase paused by the price limit/);
  assert.match(en.rest, /1\.55 USD/);
  assert.match(en.rest, /55%/);
  assert.equal(pl.when, warsawTime(ts, "pl"));
  const utc = new Intl.DateTimeFormat("pl-PL", {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts * 1000));
  assert.notEqual(pl.when, utc);
  const mint = new PublicKey(Buffer.alloc(32, 7)).toBase58();
  const parsed = parsePriceLimits({
    [mint]: entry,
    junk: { attemptPriceE9: "1", refPriceE9: "1", ts: 1 },
  });
  assert.deepEqual(parsed[mint], entry);
  assert.equal(priceLimitAlert({ token: "Crusoe", entry: parsePriceLimits({})[mint], locale: "en" }), null);
  assert.equal(priceLimitAlert({ token: "Crusoe", entry: null, locale: "pl" }), null);
  assert.equal(
    skipReasonText("price_limit", "pl"),
    "cena wzrosła ponad limit od poprzedniego zakupu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu), zakup wstrzymany",
  );
  assert.equal(
    skipReasonText("price_limit", "en"),
    "the price rose above the limit since the previous buy (+55%, growing by another 55% for each full day without a buy), purchase paused",
  );
});

test("admin panel predicate hides a wallet that is not the authority", () => {
  assert.equal(showAdminPanel("wallet", "authority"), false);
  assert.equal(showAdminPanel(null, "authority"), false);
  assert.equal(showAdminPanel("authority", null), false);
  assert.equal(showAdminPanel("authority", "authority"), true);
  const settings = read("../components/SettingsView.tsx");
  const overview = read("../components/OverviewView.tsx");
  const panel = read("../components/MintAdminPanel.tsx");
  assert.match(settings, /budget\.betaHour/);
  assert.match(settings, /beta !== false/);
  assert.match(overview, /budget\.betaHour/);
  assert.match(panel, /showAdminPanel/);
  assert.doesNotMatch(panel, /remove_mint|Usuń/);
});

test("budget copy has no weekly wording except the stale-data sentence", () => {
  const src = read("../lib/i18n.tsx");
  const pl = src.slice(src.indexOf("const pl: Dict"), src.indexOf("const en: Dict"));
  const en = src.slice(src.indexOf("const en: Dict"), src.indexOf("const dictionaries"));
  const keys = (block: string) => [...block.matchAll(/^\s*"([^"]+)":/gm)].map((hit) => hit[1]);
  const plKeys = keys(pl);
  const enKeys = keys(en);
  assert.deepEqual(plKeys, enKeys);
  for (const key of plKeys) {
    if (key === "settings.dataStale") continue;
    const plText = translate("pl", key);
    const enText = translate("en", key);
    assert.equal(/tygodn|Cotygodniow/i.test(plText), false, key);
    assert.equal(/weekly/i.test(enText), false, key);
    assert.equal(/weekly/i.test(plText), false, key);
    assert.equal(/tygodn|Cotygodniow/i.test(enText), false, key);
  }
  assert.match(translate("pl", "settings.dataStale", { names: "A" }), /> 7 dni/);
  assert.match(translate("en", "settings.dataStale", { names: "A" }), /> 7 days/);
  assert.match(translate("pl", "budget.betaHour"), /co godzinę/);
  assert.match(translate("en", "budget.betaHour"), /every hour/);
  assert.equal(translate("pl", "settings.deposits.title"), "Kaucje");
  assert.equal(translate("en", "settings.deposits.recover"), "Recover deposits");
});

test("production source has no static mint name map", () => {
  const banned = [ "MIN" + "TS =", "SYMBOL" + "_BY_NAME", "EXCLUDE_FLAG_" + "MINTS" ];
  const hits: string[] = [];
  function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name === "out") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(ts|tsx|mjs|js)$/.test(name)) continue;
      const text = readFileSync(path, "utf8");
      for (const pattern of banned) {
        if (text.includes(pattern)) hits.push(`${path}: ${pattern}`);
      }
    }
  }
  walk(join(ROOT, "lib"));
  walk(join(ROOT, "components"));
  walk(join(ROOT, "scripts"));
  assert.deepEqual(hits, []);
  let tracked = "";
  try {
    tracked = execFileSync("git", ["grep", "-n", "-e", banned[0], "-e", banned[1], "--", "lib", "components", "scripts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
  } catch (err) {
    const code = (err as { status?: number }).status;
    assert.equal(code, 1);
    tracked = "";
  }
  assert.equal(tracked.includes(banned[0]), false);
  assert.equal(tracked.includes(banned[1]), false);
});

function caseClause(src: string, fn: string, kind: string): string {
  const start = src.indexOf(`function ${fn}`);
  assert.ok(start > 0, fn);
  const body = src.slice(start);
  const at = body.indexOf(`case "${kind}":`);
  assert.ok(at > 0, `${fn} ${kind}`);
  const next = body.indexOf("case ", at + 6);
  const end = next === -1 ? body.indexOf("}", at) : next;
  return body.slice(at, end);
}

test("budget labels stay, and deposits, exclusions, and admin use their own copy", () => {
  assert.equal(translate("pl", "tx.kind.budget"), "zmiana budżetu");
  assert.equal(translate("en", "tx.kind.budget"), "budget change");
  assert.equal(translate("pl", "tx.ok.budget"), "Zapisano budżet dzienny on-chain.");
  assert.equal(translate("en", "tx.ok.budget"), "Saved the daily budget on-chain.");

  const rows = [
    ["deposits", "odzysk kaucji", "deposit recovery", "Zwrócono kaucje.", "Deposits recovered."],
    ["exclusions", "zmiana wykluczeń", "exclusion change", "Zapisano wykluczenia on-chain.", "Saved exclusions on-chain."],
    ["admin", "zmiana listy tokenów", "token list change", "Zapisano zmianę listy tokenów on-chain.", "Saved the token list change on-chain."],
  ] as const;
  for (const [kind, plKind, enKind, plOk, enOk] of rows) {
    assert.equal(translate("pl", `tx.kind.${kind}`), plKind);
    assert.equal(translate("en", `tx.kind.${kind}`), enKind);
    assert.equal(translate("pl", `tx.ok.${kind}`), plOk);
    assert.equal(translate("en", `tx.ok.${kind}`), enOk);
    assert.notEqual(plKind, translate("pl", "tx.kind.budget"));
    assert.notEqual(enKind, translate("en", "tx.kind.budget"));
    assert.notEqual(plOk, translate("pl", "tx.ok.budget"));
    assert.notEqual(enOk, translate("en", "tx.ok.budget"));
  }

  const hook = read("../lib/hooks/usePredca.ts");
  for (const kind of ["budget", "deposits", "exclusions", "admin"] as const) {
    const label = caseClause(hook, "pendingKindLabel", kind);
    const success = caseClause(hook, "successForRecord", kind);
    assert.match(label, new RegExp(`tx\\.kind\\.${kind}`));
    assert.match(success, new RegExp(`tx\\.ok\\.${kind}`));
    if (kind !== "budget") {
      assert.doesNotMatch(label, /tx\.kind\.budget/);
      assert.doesNotMatch(success, /tx\.ok\.budget/);
    }
  }

  const send = hook.slice(
    hook.indexOf("async function sendOwnerIxs"),
    hook.indexOf("async function runWithdrawAll"),
  );
  assert.match(send, /kind: "deposits" \| "exclusions" \| "admin" \| "rent_cap"/);
  assert.doesNotMatch(send, /"budget"/);
  assert.match(send, /tx\.ok\.deposits/);
  assert.match(send, /tx\.ok\.exclusions/);
  assert.match(send, /tx\.ok\.admin/);
  const budgetFn = hook.slice(
    hook.indexOf("async function setWeeklyBudget"),
    hook.indexOf("const previewBuy"),
  );
  assert.match(budgetFn, /kind: "budget"/);
  assert.match(budgetFn, /tx\.ok\.budget/);

  assert.match(read("../components/DepositsSection.tsx"), /"deposits"/);
  assert.match(read("../components/ExclusionToggles.tsx"), /"exclusions"/);
  const panelSrc = read("../components/MintAdminPanel.tsx");
  const rentAt = panelSrc.indexOf('pending.kind === "rent"');
  const listAt = panelSrc.indexOf('pending.kind === "init"');
  assert.ok(rentAt > 0 && listAt > rentAt);
  assert.match(panelSrc.slice(rentAt, listAt), /sendOwnerIxs\(\[ix\], "rent_cap"\)/);
  assert.doesNotMatch(panelSrc.slice(rentAt, listAt), /sendOwnerIxs\(\[ix\], "admin"\)/);
  assert.match(panelSrc.slice(listAt), /sendOwnerIxs\(\[ix\], "admin"\)/);

  const readme = read("../README.md");
  assert.ok(
    readme.includes(
      "Automated weekly dollar-cost averaging (DCA) into tokenized pre-IPO stocks on **Solana Mainnet**.",
    ),
  );
  assert.doesNotMatch(readme, /harmonogramu 7 dni/);
  assert.match(readme, /^# PreDCA$/m);
  assert.ok(readme.includes("PDA flag controls beta limits and cadence directly from RPC"));
  assert.ok(readme.includes("ProgramConfig"));
});
