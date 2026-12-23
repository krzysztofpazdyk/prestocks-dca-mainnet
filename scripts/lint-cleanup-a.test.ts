import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const nav = readFileSync(new URL("../components/Nav.tsx", import.meta.url), "utf8");
const runPrice = readFileSync(new URL("../lib/run-price.ts", import.meta.url), "utf8");
const weekly = readFileSync(new URL("../scripts/weekly-vault-buy.mjs", import.meta.url), "utf8");
const overview = readFileSync(new URL("../components/OverviewView.tsx", import.meta.url), "utf8");

test("Nav is English-only and has no language switcher", () => {
  assert.equal(nav.includes("LocaleBtn"), false);
  assert.equal(nav.includes("setLocale"), false);
  assert.doesNotMatch(nav, /aria-label="Language"/);
  assert.doesNotMatch(nav, /useEffect/);
  assert.match(nav, /useIsClient\(\)/);
  assert.match(nav, /const walletReady = useIsClient\(\)/);
  assert.doesNotMatch(nav, /setWalletReady/);
  assert.doesNotMatch(nav, /clusterLabel/);
  assert.match(nav, /text-xs tracking-wide uppercase/);
  assert.match(nav, /overflow-x-auto/);
  assert.match(nav, /whitespace-nowrap/);
  assert.match(nav, /min-h-11/);
});

test("run-price does not import BN", () => {
  assert.doesNotMatch(runPrice, /@coral-xyz\/anchor/);
  assert.doesNotMatch(runPrice, /\bBN\b/);
});

test("weekly-vault-buy drops the unused crankIdl helper and the no-new disable", () => {
  assert.doesNotMatch(weekly, /eslint-disable/);
  assert.doesNotMatch(weekly, /\bcrankIdl\b/);
  const fn = weekly.slice(weekly.indexOf("function assertOwnerPubkey"), weekly.indexOf("function ownerDir"));
  assert.match(fn, /new PublicKey\(s\)/);
  assert.match(fn, /catch \{\s*throw new Error\(`invalid owner pubkey: \$\{s\}`\)/);
  assert.doesNotMatch(fn, /catch\s*\(/);
});

test("buy preview effect depends on the stable previewBuy callback", () => {
  const start = overview.indexOf("const previewBuy = predca.previewBuy;");
  assert.ok(start >= 0);
  const effect = overview.slice(start, overview.indexOf("const top3Title", start));
  assert.match(effect, /void previewBuy\(names\)/);
  assert.doesNotMatch(effect, /predca\.previewBuy\(/);
  assert.match(
    effect,
    /\}, \[connected, onChainReady, top3Names, previewBuy, locale, t\]\);/,
  );
  assert.match(effect, /shownBuyPreview = previewGateOpen \? buyPreview : null/);
});
