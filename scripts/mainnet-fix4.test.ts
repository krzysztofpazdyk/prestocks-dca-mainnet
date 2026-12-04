/**
 * noir 6.0.3. One automatic attempt, no run window. Offline.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { describeAutoRun, formatRentUsdc, skipReasonText } from "../lib/auto-run-result";
import { formatWarsawWhen } from "../lib/auto-weekly-buy";
import { classifyDefer } from "../lib/account-mode";
import { APP_VERSION } from "../lib/app-version";
import { entriesFromLogs } from "../lib/history-events";
import { translate } from "../lib/i18n";
import { parseLastPass, type LastPass } from "../lib/keeper-client";
import { RUN_STATUS_COMPLETE, RUN_STATUS_OPEN, RUN_STATUS_PARTIAL, decodeMainnetCard } from "../lib/mainnet-card";
import { openManualRetry } from "../lib/mainnet-buy-guard";
import { planManualBuy, planManualRetry, type RunSnap } from "../lib/owner-buy";
import { USER_CONFIG_DISC, decodeUserConfig } from "../lib/user-config";

import { installSampleRegistry, SAMPLE_BY_NAME } from "./sample-registry";

installSampleRegistry();

const ANTH = SAMPLE_BY_NAME.Anthropic;
const OPENAI = SAMPLE_BY_NAME.OpenAI;
const SPACEX = SAMPLE_BY_NAME.SpaceX;
const NEXT = Date.UTC(2026, 10, 26, 12, 0, 0);

function snap(over: Partial<RunSnap> = {}): RunSnap {
  return {
    hasRun: true,
    runIndex: BigInt(4),
    runStatus: RUN_STATUS_OPEN,
    runOrigin: 2,
    runOpenTs: BigInt(1),
    runMints: [ANTH, OPENAI, SPACEX],
    legsDone: 0,
    weeklyBudget: BigInt(3_000_000),
    maxSlippageBps: 50,
    ...over,
  };
}

function pass(over: Partial<LastPass> = {}): LastPass {
  return {
    ts: NEXT,
    outcome: "partial",
    bought: 2,
    legs: [
      { mint: ANTH, status: "bought", reason: null, signature: "5".repeat(64), rentUsdc: null },
      { mint: OPENAI, status: "bought", reason: null, signature: "4".repeat(64), rentUsdc: "150000" },
      { mint: SPACEX, status: "skipped", reason: "no_direct_route", signature: null, rentUsdc: null },
    ],
    ...over,
  };
}

test("app version is 6.0.6", () => {
  assert.equal(APP_VERSION, "6.0.6");
});

test("lastPass accepts a good payload and drops bad fields", () => {
  const parsed = parseLastPass({
    ts: 1_700_000_000,
    outcome: "PARTIAL",
    bought: "2",
    legs: [
      { mint: ANTH, status: "Bought", signature: "3".repeat(40), rentUsdc: "0" },
      { mint: SPACEX, status: "SKIPPED", reason: "NO_DIRECT_ROUTE", signature: "9".repeat(40) },
      { mint: "not-a-mint", status: "skipped", reason: "slippage" },
      { mint: OPENAI, status: "later", reason: "slippage" },
      { status: "skipped" },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.ts, 1_700_000_000_000);
  assert.equal(parsed.outcome, "partial");
  assert.equal(parsed.bought, 2);
  assert.equal(parsed.legs.length, 2);
  assert.equal(parsed.legs[0].status, "bought");
  assert.equal(parsed.legs[0].signature?.length, 40);
  assert.equal(parsed.legs[0].rentUsdc, null);
  assert.equal(parsed.legs[1].reason, "no_direct_route");
  assert.equal(parsed.legs[1].signature, null);
  assert.equal(parseLastPass(undefined), null);
  assert.equal(parseLastPass({ legs: [{ mint: "bad", status: "nope" }] }), null);
  const unknown = parseLastPass({
    outcome: "none",
    legs: [{ mint: SPACEX, status: "skipped", reason: "keeper said no https://rpc.example/key=1" }],
  });
  assert.equal(unknown?.legs[0].reason, null);
  assert.equal(skipReasonText(unknown?.legs[0].reason ?? null, "pl"), "zakup się nie udał");
  assert.equal(/keeper/i.test(skipReasonText("keeper_down", "pl")), false);
  assert.equal(skipReasonText("no_direct_route", "pl"), "brak bezpośredniej trasy Jupitera");
});

test("automatic result shows 2 of 3, 3 of 3, 0 of 3, and counts without reasons", () => {
  const card = {
    hasRun: true,
    runStatus: RUN_STATUS_PARTIAL,
    runOrigin: 1,
    runMints: [ANTH, OPENAI, SPACEX],
    legsDone: 0b011,
    legRentUsdc: [0, 150_000, 0],
  };
  const partial = describeAutoRun({ card, lastPass: pass(), locale: "pl", nextAtMs: NEXT });
  assert.match(partial.partialHeadline ?? "", /kupiono 2 z 3 tokenów/);
  assert.equal(partial.skipped.length, 1);
  assert.match(partial.skipped[0], /SpaceX — brak bezpośredniej trasy Jupitera/);
  assert.match(partial.vaultNote ?? "", /Niewydane USDC zostało w vaulcie/);
  assert.match(partial.manualNote ?? "", /nowy zakup 3 tokenów/);
  assert.equal(partial.rentLines.length, 1);
  assert.match(partial.rentLines[0], /Założenie konta tokena OpenAI: 0,15 USDC/);
  assert.equal(partial.rentLines[0].includes("SOL"), false);
  assert.equal(/keeper/i.test(JSON.stringify(partial)), false);

  const countsOnly = describeAutoRun({ card, lastPass: null, locale: "pl" });
  assert.match(countsOnly.partialHeadline ?? "", /kupiono 2 z 3 tokenów/);
  assert.deepEqual(countsOnly.skipped, []);
  assert.equal(countsOnly.rentLines.length, 1);

  const complete = describeAutoRun({
    card: { ...card, runStatus: RUN_STATUS_COMPLETE, legsDone: 0b111, legRentUsdc: [0, 0, 0] },
    lastPass: pass({
      outcome: "complete",
      bought: 3,
      legs: pass().legs.map((leg) => ({ ...leg, rentUsdc: null })),
    }),
    locale: "pl",
  });
  assert.equal(complete.partialHeadline, null);
  assert.equal(complete.noneHeadline, null);
  assert.deepEqual(complete.rentLines, []);

  const enRent = describeAutoRun({
    card: { ...card, runStatus: RUN_STATUS_COMPLETE, legsDone: 0b111 },
    lastPass: null,
    locale: "en",
  });
  assert.match(enRent.rentLines[0], /Token account setup for OpenAI: 0\.15 USDC/);

  const none = describeAutoRun({
    card: null,
    lastPass: pass({
      outcome: "none",
      bought: 0,
      legs: [
        { mint: ANTH, status: "skipped", reason: "vault_low", signature: null, rentUsdc: null },
        { mint: OPENAI, status: "skipped", reason: "vault_low", signature: null, rentUsdc: null },
        { mint: SPACEX, status: "skipped", reason: "vault_low", signature: null, rentUsdc: null },
      ],
    }),
    locale: "pl",
    nextAtMs: NEXT,
  });
  assert.match(none.noneHeadline ?? "", /nic nie kupiono \(za mało USDC w vaulcie\)/);
  assert.match(none.noneHeadline ?? "", new RegExp(formatWarsawWhen(NEXT, "pl").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(none.partialHeadline, null);

  const manual = describeAutoRun({
    card: { ...card, runOrigin: 2, legRentUsdc: [150_000, 0, 0] },
    lastPass: pass(),
    locale: "pl",
  });
  assert.deepEqual(manual.rentLines, []);
  assert.equal(manual.partialHeadline, null);
  assert.equal(formatRentUsdc(0, "pl"), null);
  assert.equal(formatRentUsdc(-1, "en"), null);
  assert.equal(formatRentUsdc(1_000_000, "pl"), "1");
});

test("manual buy is always a new run and does not depend on age", () => {
  const mints = [ANTH, OPENAI, SPACEX];
  const none = planManualBuy(snap({ hasRun: false }), mints);
  assert.equal(none.runIndex, BigInt(0));
  assert.equal(none.supersedes, false);
  assert.equal(none.kind, "open");
  for (const status of [RUN_STATUS_COMPLETE, RUN_STATUS_PARTIAL]) {
    const plan = planManualBuy(snap({ runStatus: status, runIndex: BigInt(7) }), mints);
    assert.equal(plan.kind, "open");
    assert.equal(plan.runIndex, BigInt(8));
    assert.equal(plan.supersedes, false);
    assert.deepEqual(plan.legs, [0, 1, 2]);
  }
  for (const origin of [1, 2]) {
    const young = planManualBuy(snap({ runOrigin: origin, runOpenTs: BigInt(1), runIndex: BigInt(2) }), mints);
    const old = planManualBuy(snap({ runOrigin: origin, runOpenTs: BigInt(34_560_001), runIndex: BigInt(2) }), mints);
    assert.equal(young.kind, "open");
    assert.equal(old.kind, "open");
    assert.equal(young.runIndex, BigInt(3));
    assert.equal(old.runIndex, young.runIndex);
    assert.equal(young.supersedes, true);
    assert.equal(old.supersedes, true);
    assert.deepEqual(young.legs, [0, 1, 2]);
  }
  assert.equal(translate("pl", "mainnet.supersedes"), "Poprzedni niedokończony zakup zostanie zamknięty.");
  assert.equal(translate("en", "mainnet.supersedes"), "The previous unfinished purchase will be closed.");
});

test("retry stays on an open manual run and ignores age", () => {
  const openManual = snap({ legsDone: 0b101, runOpenTs: BigInt(34_560_001) });
  assert.equal(openManualRetry(openManual), true);
  assert.equal(openManualRetry(snap({ legsDone: 0b101, runOpenTs: BigInt(1) })), true);
  const retry = planManualRetry(openManual);
  assert.ok(retry);
  assert.equal(retry.kind, "continue");
  assert.equal(retry.runIndex, openManual.runIndex);
  assert.deepEqual(retry.legs, [1]);
  assert.equal(retry.supersedes, false);
  assert.equal(openManualRetry(snap({ runOrigin: 1, legsDone: 0b001 })), false);
  assert.equal(openManualRetry(snap({ runStatus: RUN_STATUS_PARTIAL, legsDone: 0b001 })), false);
  assert.equal(openManualRetry(snap({ runStatus: RUN_STATUS_COMPLETE, legsDone: 0b111 })), false);
  assert.equal(planManualRetry(snap({ runOrigin: 1, legsDone: 0b001 })), null);
});

test("withdraw and close do not look at the run", () => {
  const status = readFileSync(new URL("../lib/predca-status.ts", import.meta.url), "utf8");
  const withdraw = status.slice(status.indexOf("export function withdrawUi"), status.indexOf("export function rpcReadErrorMessage"));
  assert.equal(/runStatus|hasRun|legsDone|RUN_STATUS/.test(withdraw), false);
  const close = readFileSync(new URL("../lib/close-account.ts", import.meta.url), "utf8");
  const closeUi = close.slice(close.indexOf("export function closeAccountUi"), close.indexOf("export function modeOfConfig"));
  assert.equal(/runStatus|hasRun|legsDone|RUN_STATUS/.test(closeUi), false);
  const overview = readFileSync(new URL("../components/OverviewView.tsx", import.meta.url), "utf8");
  const disabled = overview.slice(overview.indexOf("const withdrawDisabled"), overview.indexOf("const showWithdraw"));
  assert.equal(/runStatus|hasRun|legsDone|RUN_STATUS/.test(disabled), false);
});

test("reserved run errors have no numbers and no window", () => {
  const keys = [
    "mainnet.buy.6011",
    "mainnet.buy.6017",
    "mainnet.buy.6020",
    "mainnet.buy.6023",
    "auto.error.predca.6017",
    "auto.error.predca.6020",
    "auto.error.predca.6023",
  ];
  for (const key of keys) {
    for (const locale of ["pl", "en"] as const) {
      const text = translate(locale, key);
      assert.equal(/\d/.test(text), false, `${locale} ${key} ${text}`);
      assert.equal(/24|godzin|hour|okno|window|doba/i.test(text), false, text);
    }
  }
  assert.equal(translate("pl", "auto.error.predca.6011"), "Nieprawidłowa cena tokena.");
  assert.match(translate("pl", "mainnet.buy.6011"), /zastąpiony nowszym/);
});

test("visible copy does not announce a new token account", () => {
  const i18n = readFileSync(new URL("../lib/i18n.tsx", import.meta.url), "utf8");
  for (const phrase of ["nowy token", "nowe konto", "brak konta tokena"]) {
    assert.equal(i18n.toLowerCase().includes(phrase), false, phrase);
  }
  assert.equal(classifyDefer({ phase: "deferred", deferReason: "owner_ata_missing" }), null);
  assert.equal(classifyDefer({ phase: "deferred", error: "later" }), "queued");
  const hook = readFileSync(new URL("../lib/hooks/usePredca.ts", import.meta.url), "utf8");
  assert.equal(hook.includes("Nie udało się odczytać kaucji konta tokena."), false);
  assert.equal(hook.includes("The token account deposit could not be read."), false);
});

test("the card decoder reads leg_rent_usdc and a 138-byte event keeps the timestamp", () => {
  const data = Buffer.alloc(314);
  Buffer.from(USER_CONFIG_DISC).copy(data, 0);
  data[62] = 1;
  data.writeBigUInt64LE(BigInt(7), 63);
  data[71] = RUN_STATUS_PARTIAL;
  data[72] = 1;
  data.writeUInt32LE(150_000, 282);
  data.writeUInt32LE(0, 286);
  data.writeUInt32LE(20, 290);
  const decoded = decodeUserConfig(Uint8Array.from(data));
  assert.deepEqual(decoded.mainnet?.legRentUsdc, [150_000, 0, 20]);
  assert.equal(decodeMainnetCard(Uint8Array.from(data)).runFeeUsdc, BigInt(0));

  const owner = Keypair.generate().publicKey;
  const program = Keypair.generate().publicKey;
  const disc = Uint8Array.from([145, 168, 142, 201, 54, 25, 100, 188]);
  const bytes = Buffer.alloc(138);
  Buffer.from(disc).copy(bytes, 0);
  Buffer.from(owner.toBytes()).copy(bytes, 8);
  bytes.writeBigUInt64LE(BigInt(4), 40);
  bytes[48] = 1;
  bytes[49] = 1;
  Buffer.from(new Uint8Array(32)).copy(bytes, 50);
  bytes.writeBigUInt64LE(BigInt(1_000_000), 82);
  bytes.writeBigUInt64LE(BigInt(5), 90);
  bytes.writeBigUInt64LE(BigInt(0), 106);
  bytes.writeBigUInt64LE(BigInt(150_000), 114);
  bytes.writeBigInt64LE(BigInt(1_700_000_111), 122);
  bytes.writeBigUInt64LE(BigInt(90), 130);
  const logs = [
    `Program ${program.toBase58()} invoke [1]`,
    `Program data: ${bytes.toString("base64")}`,
    `Program ${program.toBase58()} success`,
  ];
  const rows = entriesFromLogs(logs, program, owner.toBase58(), owner.toBase58(), "sig");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ts, 1_700_000_111);
  assert.equal(rows[0].slot, 90);
  assert.equal(rows[0].feeUsdc, BigInt(0));
});
