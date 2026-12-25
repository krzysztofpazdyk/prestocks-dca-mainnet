/**
 * Displayed Top-3 uses the same exclusion rule as a mainnet buy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { displayedTop3 } from "../lib/exclude-flags";
import { bitmapWithBit, emptyExcludeBitmap } from "../lib/mainnet-ix";
import { installTokenRegistry, type RegistryToken } from "../lib/token-registry";
import { installSampleRegistry, sampleTokens } from "./sample-registry";

installSampleRegistry();

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

describe("displayed top3", { concurrency: 1 }, () => {
test("an on-chain exclusion never stays in Top-3 and the pool fills the slot", () => {
  const flags = bitmapWithBit(emptyExcludeBitmap(), 5, true);
  const ranked = [
    { name: "Anthropic", score: 5 },
    { name: "OpenAI", score: 4 },
    { name: "Kalshi", score: 3 },
    { name: "Anduril", score: 2 },
    { name: "SpaceX", score: 1 },
  ];
  const shown = displayedTop3(ranked, flags, []);
  assert.deepEqual(
    shown.map((row) => row.name),
    ["Anthropic", "OpenAI", "Anduril"],
  );
  assert.equal(shown.some((row) => row.name === "Kalshi"), false);
  assert.equal(shown[2]?.score, 2);
});

test("local exclusions and retired names are skipped the same way", () => {
  const retired = sampleTokens(true).map((token): RegistryToken =>
    token.name === "OpenAI" ? { ...token, active: false } : token,
  );
  installTokenRegistry(retired);
  try {
    const ranked = [
      { name: "Anthropic" },
      { name: "OpenAI" },
      { name: "SpaceX" },
      { name: "Anduril" },
      { name: "Neuralink" },
    ];
    const shown = displayedTop3(ranked, emptyExcludeBitmap(), ["SpaceX"]);
    assert.deepEqual(
      shown.map((row) => row.name),
      ["Anthropic", "Anduril", "Neuralink"],
    );
  } finally {
    installSampleRegistry();
  }
});

test("Overview shows the filtered trio from the ranking pool", () => {
  const overview = source("../components/OverviewView.tsx");
  const display = overview.slice(
    overview.indexOf("const rankedForTop3"),
    overview.indexOf("const top3Names"),
  );
  assert.match(display, /displayedTop3\(/);
  assert.match(display, /excludeBitmap/);
  assert.match(display, /readExclusions\(\)/);
  assert.match(display, /active\?\.pool/);
  const purchase = overview.slice(
    overview.indexOf("async function handlePurchase"),
    overview.indexOf("const depositPresentation"),
  );
  assert.match(purchase, /proposeMainnetTrio\(/);
});
});
