/**
 * basePath: unset stays the historical default. "" and "/" are the site root.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appBasePath, publicBasePath, withBasePath } from "../lib/base-path";
import { resetRuntimeConfigForTests, runtimeConfigRequestUrl } from "../lib/runtime-config";

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("an explicit empty base path is the site root", () => {
  assert.equal(publicBasePath(undefined), "/prestocks-dca-noir");
  assert.equal(publicBasePath(""), "");
  assert.equal(publicBasePath("   "), "");
  assert.equal(publicBasePath("/"), "");
  assert.equal(publicBasePath("/prestocks-dca-mainnet"), "/prestocks-dca-mainnet");
  assert.equal(publicBasePath("/prestocks-dca-mainnet/"), "/prestocks-dca-mainnet");
});

test("appBasePath follows NEXT_PUBLIC_BASE_PATH and the redirect keeps it", () => {
  const previous = process.env.NEXT_PUBLIC_BASE_PATH;
  try {
    delete process.env.NEXT_PUBLIC_BASE_PATH;
    assert.equal(appBasePath(), "/prestocks-dca-noir");
    assert.equal(withBasePath("/settings"), "/prestocks-dca-noir/settings/");
    process.env.NEXT_PUBLIC_BASE_PATH = "";
    assert.equal(appBasePath(), "");
    assert.equal(withBasePath("/history"), "/history/");
    process.env.NEXT_PUBLIC_BASE_PATH = "/";
    assert.equal(withBasePath("settings"), "/settings/");
    process.env.NEXT_PUBLIC_BASE_PATH = "/prestocks-dca-mainnet";
    assert.equal(withBasePath("/settings"), "/prestocks-dca-mainnet/settings/");
    resetRuntimeConfigForTests();
    assert.match(runtimeConfigRequestUrl(7), /\/prestocks-dca-mainnet\/config\.json\?t=7$/);
    process.env.NEXT_PUBLIC_BASE_PATH = "";
    assert.match(runtimeConfigRequestUrl(7), /^\/config\.json\?t=7$/);
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previous;
    resetRuntimeConfigForTests();
  }
});

test("next, the jev proxy, and the live proxy share publicBasePath", () => {
  const next = source("../next.config.ts");
  const jev = source("../lib/ai-rank.ts");
  const live = source("../lib/prestocks.ts");
  const runtime = source("../lib/runtime-config.ts");
  assert.match(next, /publicBasePath\(process\.env\.NEXT_PUBLIC_BASE_PATH\)/);
  assert.match(next, /assetPrefix: basePath/);
  assert.doesNotMatch(next, /NEXT_PUBLIC_BASE_PATH\?\.trim\(\)/);
  assert.match(jev, /appBasePath\(\)/);
  assert.match(live, /appBasePath\(\)/);
  assert.match(runtime, /appBasePath/);
  assert.doesNotMatch(jev, /prestocks-dca-noir/);
  assert.doesNotMatch(live, /prestocks-dca-noir/);
  const production = source("../.env.production");
  assert.match(production, /^NEXT_PUBLIC_BASE_PATH=\/prestocks-dca-mainnet$/m);
});
