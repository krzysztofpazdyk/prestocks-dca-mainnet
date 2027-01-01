/**
 * K-A: BUILD_ENV is inlined property by property.
 * Offline. RPC, Jupiter, and the wallet are not used.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_VERSION } from "../lib/app-version";
import { BUILD_ENV, activeCluster } from "../lib/cluster";
import { privyAppId, privyRpcEndpoints, privySolanaChain } from "../lib/privy-chain";
import { programId, usdcMintOrNull } from "../lib/predca";
import { USDC_MAINNET_MINT } from "../lib/universe";

const LITERAL_KEYS = [
  "NEXT_PUBLIC_CLUSTER",
  "NEXT_PUBLIC_RPC_URL",
  "NEXT_PUBLIC_USDC_MINT",
  "NEXT_PUBLIC_PREDCA_PROGRAM_ID",
  "NEXT_PUBLIC_PRIVY_APP_ID",
  "NEXT_PUBLIC_SOLANA_RPC",
  "NEXT_PUBLIC_ALLOW_LOCAL_RPC",
  "NODE_ENV",
] as const;

const MAINNET = {
  NEXT_PUBLIC_CLUSTER: "mainnet",
  NEXT_PUBLIC_RPC_URL: "https://placeholder.helius-rpc.com",
  NEXT_PUBLIC_USDC_MINT: "not-the-canonical-mint",
  NEXT_PUBLIC_PREDCA_PROGRAM_ID: "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF",
  NEXT_PUBLIC_PRIVY_APP_ID: " public-app-id ",
  NODE_ENV: "production",
};

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("BUILD_ENV reads each public field literally and is not process.env", () => {
  const src = source("../lib/cluster.ts");
  assert.notEqual(BUILD_ENV, process.env);
  for (const key of LITERAL_KEYS) {
    assert.match(src, new RegExp(`^\\s+${key}: process\\.env\\.${key},$`, "m"));
  }
  assert.doesNotMatch(src, /process\.env\[/);
  assert.doesNotMatch(src, /=\s*process\.env\b/);
});

test("cluster, predca, and privy default to BUILD_ENV", () => {
  const cluster = source("../lib/cluster.ts");
  assert.match(cluster, /BUILD_ENV/);
  assert.doesNotMatch(cluster, /=\s*process\.env\b/);
  for (const rel of ["../lib/predca.ts", "../lib/privy-chain.ts"]) {
    const src = source(rel);
    assert.match(src, /BUILD_ENV/);
    assert.doesNotMatch(src, /process\.env/);
  }
  const flipped = BUILD_ENV.NEXT_PUBLIC_CLUSTER === "mainnet" ? "devnet" : "mainnet";
  const previous = process.env.NEXT_PUBLIC_CLUSTER;
  process.env.NEXT_PUBLIC_CLUSTER = flipped;
  try {
    assert.equal(activeCluster(), activeCluster(BUILD_ENV));
    assert.equal(privySolanaChain(), privySolanaChain(BUILD_ENV));
    assert.notEqual(activeCluster(), activeCluster({ NEXT_PUBLIC_CLUSTER: flipped }));
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_CLUSTER;
    else process.env.NEXT_PUBLIC_CLUSTER = previous;
  }
});

test("usdc mint and privy follow a provided env", () => {
  assert.equal(APP_VERSION, "6.0.6");
  assert.equal(usdcMintOrNull({}) , null);
  assert.equal(usdcMintOrNull(MAINNET)?.toBase58(), USDC_MAINNET_MINT);
  assert.equal(privySolanaChain({}), "solana:devnet");
  assert.equal(privySolanaChain(MAINNET), "solana:mainnet");
  assert.equal(privyAppId(MAINNET), "public-app-id");
  assert.equal(privyRpcEndpoints(MAINNET)?.http, "https://placeholder.helius-rpc.com");
  assert.equal(
    privyRpcEndpoints({
      NEXT_PUBLIC_CLUSTER: "mainnet",
      NEXT_PUBLIC_RPC_URL: "https://api.devnet.solana.com",
    }),
    null,
  );
  assert.equal(programId(MAINNET).toBase58(), MAINNET.NEXT_PUBLIC_PREDCA_PROGRAM_ID);
});

test("pages workflow builds mainnet on dispatch and still deploys", () => {
  const pages = source("../.github/workflows/pages.yml");
  assert.match(pages, /workflow_dispatch/);
  assert.doesNotMatch(pages, /(^|\n)\s*push:/);
  assert.doesNotMatch(pages, /pull_request/);
  assert.match(pages, /deploy-pages@v4/);
  assert.match(pages, /upload-pages-artifact@v3/);
  assert.match(pages, /NEXT_PUBLIC_CLUSTER:\s*mainnet/);
  assert.match(pages, /4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF/);
  assert.match(pages, /EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/);
  assert.match(pages, /secrets\.NEXT_PUBLIC_RPC_URL/);
  assert.match(pages, /secrets\.NEXT_PUBLIC_DCA_API_URL/);
  assert.match(pages, /secrets\.NEXT_PUBLIC_KEEPER_URL/);
  assert.match(pages, /check-mainnet-bundle\.mjs/);
  assert.doesNotMatch(pages, /predca-api\.onrender\.com/);

  const requireStart = pages.indexOf("name: Require mainnet secrets");
  const buildStart = pages.indexOf("name: Build static export");
  assert.ok(requireStart >= 0 && buildStart > requireStart);
  const requireStep = pages.slice(requireStart, buildStart);
  for (const name of [
    "NEXT_PUBLIC_RPC_URL",
    "NEXT_PUBLIC_DCA_API_URL",
    "NEXT_PUBLIC_KEEPER_URL",
    "NEXT_PUBLIC_TYPESAFE_DEFAULT_KEY",
    "HELIUS_RPC_URL",
  ]) {
    assert.match(requireStep, new RegExp(`secrets\\.${name}`));
    assert.match(requireStep, new RegExp(`missing secret ${name}`));
  }

  assert.doesNotMatch(pages, /until mainnet/);
  assert.match(requireStep, /refusing to build without the five mainnet secrets/);
  assert.doesNotMatch(requireStep, /four mainnet secrets/);

  const writeStart = pages.indexOf("name: Write runtime config.json");
  const checkStart = pages.indexOf("name: Check export paths");
  const acceptStart = pages.indexOf("name: Acceptance checks");
  const uploadStart = pages.indexOf("name: Upload Pages artifact");
  assert.ok(writeStart > buildStart);
  assert.ok(checkStart > writeStart);
  assert.ok(acceptStart > checkStart && uploadStart > acceptStart);

  const buildStep = pages.slice(buildStart, writeStart);
  assert.match(
    buildStep,
    /NEXT_PUBLIC_TYPESAFE_DEFAULT_KEY:\s*\$\{\{\s*secrets\.NEXT_PUBLIC_TYPESAFE_DEFAULT_KEY\s*\}\}/,
  );
  assert.match(
    buildStep,
    /HELIUS_RPC_URL:\s*\$\{\{\s*secrets\.HELIUS_RPC_URL\s*\}\}/,
  );
  assert.doesNotMatch(buildStep, /NEXT_PUBLIC_HELIUS_RPC_URL/);

  const writeStep = pages.slice(writeStart, checkStart);
  assert.match(writeStep, /out\/config\.json/);
  assert.doesNotMatch(writeStep, /HELIUS_RPC_URL/);

  const checkStep = pages.slice(checkStart, acceptStart);
  assert.match(checkStep, /\/prestocks-dca-mainnet\/_next\//);
  assert.match(checkStep, /prestocks-dca-noir3/);
  assert.match(checkStep, /out\/config\.json/);
  assert.doesNotMatch(checkStep, /HELIUS_RPC_URL/);

  const acceptStep = pages.slice(acceptStart, uploadStart);
  assert.match(acceptStep, /node scripts\/check-mainnet-bundle\.mjs/);
  assert.match(
    acceptStep,
    /HELIUS_RPC_URL:\s*\$\{\{\s*secrets\.HELIUS_RPC_URL\s*\}\}/,
  );
  assert.equal((pages.match(/secrets\.HELIUS_RPC_URL/g) ?? []).length, 3);
  assert.doesNotMatch(pages.slice(uploadStart), /HELIUS_RPC_URL/);
  assert.doesNotMatch(pages, /set -x/);
  assert.doesNotMatch(pages, /NEXT_PUBLIC_HELIUS_RPC_URL/);
});
