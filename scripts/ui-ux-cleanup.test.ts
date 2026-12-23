/**
 * UI cleanup: English-only copy, text amounts, Wallet Standard autoConnect,
 * and no dead mainnet "Sign and save" control.
 * Offline. No RPC, no Jupiter call, no wallet extension.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { clampDecimalAmount, parseDecimalAmount } from "../lib/amount-input";
import { parseManualTotalUsd } from "../lib/beta-limits";
import { pickerNameOrder, type PickerWallet } from "../lib/connect-picker";
import { adapterAutoConnectFor } from "../lib/connect-wallet";
import { translate } from "../lib/i18n";
import {
  getLocaleSnapshot,
  readStoredLocale,
  writeStoredLocale,
} from "../lib/locale-store";

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function row(name: string, readyState: string): PickerWallet {
  return { adapter: { name }, readyState };
}

test("the shell is English-only and has no locale toggle", () => {
  const nav = source("../components/Nav.tsx");
  const layout = source("../app/layout.tsx");
  const i18n = source("../lib/i18n.tsx");
  assert.equal(nav.includes("LocaleBtn"), false);
  assert.equal(nav.includes('code="pl"'), false);
  assert.equal(nav.includes('code="en"'), false);
  assert.match(layout, /<html\s+lang="en"/);
  assert.doesNotMatch(layout, /lang="pl"/);
  assert.match(i18n, /translate\("en"/);
  assert.match(i18n, /writeStoredLocale\("en"\)/);
  assert.equal(readStoredLocale(), "en");
  assert.equal(getLocaleSnapshot(), "en");
  writeStoredLocale("pl");
  assert.equal(readStoredLocale(), "en");
  assert.equal(translate("en", "nav.overview"), "Overview");
  assert.equal(translate("en", "pnl.title"), "Profit and loss");
  assert.equal(i18n.includes("overview.clusterMainnet"), false);
});

test("deposit and withdraw text clears to empty and accepts a comma", () => {
  assert.equal(parseDecimalAmount(""), null);
  assert.equal(parseDecimalAmount("0"), null);
  assert.equal(parseDecimalAmount("1."), null);
  assert.equal(parseDecimalAmount("abc"), null);
  assert.equal(parseDecimalAmount("1,5"), 1.5);
  assert.equal(parseDecimalAmount("12.25"), 12.25);
  assert.equal(clampDecimalAmount(40, 12), 12);
  assert.equal(clampDecimalAmount(4, 12), 4);

  const overview = source("../components/OverviewView.tsx");
  assert.match(overview, /useState\(""\)/);
  assert.doesNotMatch(overview, /useState\(500\)/);
  assert.match(overview, /type="text"/);
  assert.match(overview, /inputMode="decimal"/);
  assert.match(overview, /placeholder="0"/);
  assert.match(overview, /normalizeDecimalInput\(e\.target\.value\)/);
  assert.match(overview, /withdrawSending === "partial"/);
  assert.match(overview, /withdrawSending === "all"/);
  assert.match(overview, /t\("withdraw\.sending"\)/);
  const purchase = overview.slice(
    overview.indexOf("async function handlePurchase"),
    overview.indexOf("const depositPresentation"),
  );
  assert.match(purchase, /parseManualTotalUsd\(manualText\)/);
  assert.match(purchase, /if \(totalUsd == null\) return/);
  assert.doesNotMatch(purchase, /manualStored \?\? purchaseAmount/);
});

test("an empty or unfinished manual amount does not buy", () => {
  assert.equal(parseManualTotalUsd(""), null);
  assert.equal(parseManualTotalUsd("1."), null);
  assert.equal(parseManualTotalUsd("abc"), null);
  assert.equal(parseManualTotalUsd("1,25"), 1.25);
  const overview = source("../components/OverviewView.tsx");
  assert.match(overview, /manualInputInvalid/);
  assert.match(overview, /manualParsed == null/);
  assert.match(
    overview,
    /disabled=\{\s*purchaseDisabled \|\|\s*manualInputInvalid/,
  );
});

test("Wallet Standard wallets auto-connect and lead the picker", () => {
  assert.equal(adapterAutoConnectFor("Jupiter Mobile"), true);
  assert.equal(adapterAutoConnectFor("Phantom"), true);
  assert.equal(adapterAutoConnectFor("Privy"), false);

  const installed = WalletReadyState.Installed;
  const loadable = WalletReadyState.Loadable;
  assert.deepEqual(
    pickerNameOrder([
      row("Phantom", loadable),
      row("Solflare", WalletReadyState.NotDetected),
      row("Jupiter Mobile", installed),
      row("Backpack", loadable),
    ]),
    ["Jupiter Mobile", "Phantom", "Solflare"],
  );
  assert.deepEqual(
    pickerNameOrder([
      row("Phantom", installed),
      row("Jupiter Mobile", installed),
      row("Solflare", loadable),
    ]),
    ["Phantom", "Jupiter Mobile", "Solflare"],
  );

  const button = source("../components/ConnectWalletButton.tsx");
  assert.match(button, /return ready === WalletReadyState\.Installed/);
  assert.doesNotMatch(button, /WalletReadyState\.Loadable/);
  assert.match(button, /pickerNameOrder\(job\.wallets\)/);
  assert.match(button, /extraInstalledWallets\(job\.wallets\)/);
  assert.match(button, /addEventListener\("mousedown"/);
  assert.doesNotMatch(button, /t\("connect\.privyHint"\)/);
});

test("mainnet settings hide the dead sign-and-save control", () => {
  const settings = source("../components/SettingsView.tsx");
  const toggles = source("../components/ExclusionToggles.tsx");
  assert.match(settings, /\{prefsDirty \?/);
  assert.match(settings, /isMainnetCluster\(\) \? null : \(/);
  assert.match(settings, /void signAndSavePrefs\(\)/);
  assert.match(settings, /if \(isMainnetCluster\(\)\) return;/);
  assert.doesNotMatch(settings, /<BetaBanner/);
  assert.doesNotMatch(settings, /<label[\s\S]*<ExclusionToggles/);
  const saveAt = settings.indexOf("function saveByok()");
  const nextFn = settings.indexOf("const canSign", saveAt);
  const saveBody = settings.slice(saveAt, nextFn);
  assert.match(saveBody, /setByokError\(t\("settings\.byokSaveFailed"\)\)/);
  assert.doesNotMatch(saveBody, /writeExclusionsRaw|writeDeadlineInvalid|writeIpoPremiumMatters|writeBuyDespiteIpo/);
  assert.doesNotMatch(toggles, /<label/);
  assert.match(toggles, /aria-labelledby=\{labelId\}/);
  assert.match(toggles, /if \(!signature\) return/);
});
