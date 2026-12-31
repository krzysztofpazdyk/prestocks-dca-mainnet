/**
 * Displayed Top-3 uses the same exclusion rule as a mainnet buy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { displayedTop3 } from "../lib/exclude-flags";
import { bitmapWithBit, emptyExcludeBitmap } from "../lib/mainnet-ix";
import { recommendTop3 } from "../lib/rank-prefs";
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
  assert.match(display, /recommendTop3\(/);
  assert.match(display, /filterPastDeadline\(active\?\.top3/);
  assert.match(
    overview,
    /generated \?\? \(restored \? rankView\(restored\.rank\) : null\)/,
  );
});

test("on-chain and local exclusions are both removed", () => {
  const flags = bitmapWithBit(emptyExcludeBitmap(), 5, true);
  const ranked = [
    { name: "Anthropic", score: 5 },
    { name: "OpenAI", score: 4 },
    { name: "Kalshi", score: 3 },
    { name: "Anduril", score: 2 },
    { name: "SpaceX", score: 1 },
  ];
  const shown = displayedTop3(ranked, flags, ["OpenAI"]);
  assert.deepEqual(
    shown.map((row) => row.name),
    ["Anthropic", "Anduril", "SpaceX"],
  );
});

test("a punctuation alias is excluded from recommendations", () => {
  const ranked = [
    { name: "SpaceX", score: 5 },
    { name: "OpenAI", score: 4 },
    { name: "Kalshi", score: 3 },
    { name: "Anduril", score: 2 },
  ];
  const shown = displayedTop3(ranked, emptyExcludeBitmap(), ["Space-X"]);
  assert.deepEqual(
    shown.map((row) => row.name),
    ["OpenAI", "Kalshi", "Anduril"],
  );
  const aliasRow = displayedTop3(
    [{ name: "Space-X", score: 9 }, { name: "OpenAI", score: 1 }, { name: "Kalshi", score: 1 }, { name: "Anduril", score: 1 }],
    emptyExcludeBitmap(),
    ["SpaceX"],
  );
  assert.equal(aliasRow.some((row) => row.name === "Space-X"), false);
});

test("the fixed xAI exclusion and an all-excluded list leave no banned name", () => {
  const xai = "xaiMint111111111111111111111111111111111111";
  installTokenRegistry([
    ...sampleTokens(true),
    {
      mint: xai,
      index: 8,
      active: true,
      name: "xAI",
      symbol: "XAI",
      image: null,
      externalUrl: null,
    },
  ]);
  try {
    const ranked = [
      { name: "xAI", score: 9 },
      { name: "x.AI", score: 8 },
      { name: "OpenAI", score: 3 },
      { name: "Kalshi", score: 2 },
      { name: "Anduril", score: 1 },
    ];
    const hidden = displayedTop3(ranked, emptyExcludeBitmap(), ["xAI"]);
    assert.equal(hidden.some((row) => row.name === "xAI" || row.name === "x.AI"), false);
    assert.deepEqual(
      hidden.map((row) => row.name),
      ["OpenAI", "Kalshi", "Anduril"],
    );
    const none = displayedTop3(
      ranked,
      emptyExcludeBitmap(),
      ["xAI", "OpenAI", "Kalshi", "Anduril", "Anthropic", "Neuralink", "FigureAI", "Polymarket", "SpaceX"],
    );
    assert.deepEqual(none, []);
  } finally {
    installSampleRegistry();
  }
});
});

const NOW = 1_700_000_000_000;

function pick(name: string, extra: { deadline_at?: number | null; mint?: string } = {}) {
  return { name, score: 1, deadline_at: null as number | null, mint: extra.mint, ...extra };
}

describe("non-mainnet recommendation filter", () => {
  test("a saved exclusion drops the token and the pool fills the slot", () => {
    const top3 = [pick("OpenAI"), pick("Kalshi"), pick("SpaceX")];
    const pool = [...top3, pick("Anduril"), pick("Neuralink")];
    const shown = recommendTop3(top3, pool, ["xAI", "Kalshi"], NOW);
    assert.deepEqual(
      shown.map((row) => row.name),
      ["OpenAI", "SpaceX", "Anduril"],
    );
  });

  test("duplicates and expired tokens are not used to fill a slot", () => {
    const past = NOW - 1000;
    const top3 = [pick("OpenAI", { deadline_at: past }), pick("OpenAI", { deadline_at: past }), pick("Kalshi")];
    const pool = [
      pick("OpenAI", { deadline_at: past }),
      pick("Kalshi"),
      pick("SpaceX"),
      pick("Kalshi"),
    ];
    const shown = recommendTop3(top3, pool, ["xAI"], NOW);
    assert.deepEqual(
      shown.map((row) => row.name),
      ["Kalshi", "SpaceX"],
    );
    assert.equal(shown.some((row) => row.name === "OpenAI"), false);
  });

  test("removing an exclusion makes that token eligible on the next call", () => {
    const top3 = [pick("OpenAI"), pick("Kalshi"), pick("SpaceX")];
    const hidden = recommendTop3(top3, top3, ["xAI", "OpenAI"], NOW);
    assert.equal(hidden.some((row) => row.name === "OpenAI"), false);
    const shown = recommendTop3(top3, top3, ["xAI"], NOW);
    assert.equal(shown[0]?.name, "OpenAI");
    assert.equal(shown.length, 3);
  });

  test("every excluded token stays out, including when the list is shorter than three", () => {
    const top3 = [pick("OpenAI"), pick("Kalshi"), pick("SpaceX")];
    const shown = recommendTop3(top3, [...top3, pick("Anduril")], ["xAI", "OpenAI", "Kalshi", "SpaceX", "Anduril"], NOW);
    assert.deepEqual(shown, []);
  });
});
