/**
 * SIWS message and one-time nonce. Offline. No wallet and no RPC.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  KeeperNonceError,
  buildSiwsKeeperMessage,
  fetchKeeperNonce,
  keeperDisable,
  keeperEnable,
  keeperPushPrefs,
  keeperRegister,
  keeperRun,
  siwsTimestamp,
} from "../lib/keeper-client";
import { resetRuntimeConfigForTests } from "../lib/runtime-config";

const OWNER = "Owner111111111111111111111111111111111111111";
const NOW = Date.parse("2026-12-25T10:00:00.400Z");

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

describe("SIWS nonce", { concurrency: 1 }, () => {
test("the SIWS message matches parse_siws_message line for line", () => {
  const message = buildSiwsKeeperMessage({
    domain: "Predca.APP",
    address: OWNER,
    action: "enable",
    nonce: "nonce-token_1",
    nowMs: NOW,
  });
  assert.equal(
    message,
    [
      "predca.app wants you to sign in with your Solana account:",
      OWNER,
      "",
      "action:enable",
      "fees:v2 0.1% + network cost",
      "",
      "URI: https://predca.app",
      "Version: 1",
      "Chain ID: mainnet",
      "Nonce: nonce-token_1",
      "Issued At: 2026-12-25T10:00:00Z",
      "Expiration Time: 2026-12-25T10:05:00Z",
    ].join("\n"),
  );
  assert.equal(message.includes("Predca keeper authorization"), false);
  assert.equal(siwsTimestamp(NOW), "2026-12-25T10:00:00Z");
  assert.equal(siwsTimestamp(NOW + 300_000), "2026-12-25T10:05:00Z");
});

test("each mutating action fetches a fresh nonce and does not reuse it", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  const previousLocation = (globalThis as { location?: { hostname: string } }).location;
  const previousKeeper = process.env.NEXT_PUBLIC_KEEPER_URL;
  const previousApi = process.env.NEXT_PUBLIC_DCA_API_URL;
  delete process.env.NEXT_PUBLIC_KEEPER_URL;
  delete process.env.NEXT_PUBLIC_DCA_API_URL;
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { hostname: "KrzysztofPazdyk.GitHub.io" },
  });
  const nonces = ["aaaa1111", "bbbb2222", "cccc3333", "dddd4444", "eeee5555"];
  const seen: string[] = [];
  let nonceGets = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("config.json")) {
      return new Response(JSON.stringify({ dcaApiUrl: "", keeperUrl: "" }), { status: 200 });
    }
    if (url.includes("/nonce")) {
      nonceGets += 1;
      assert.equal(method, "GET");
      assert.match(url, new RegExp(`/nonce\\?owner=${OWNER}$`));
      const nonce = nonces[nonceGets - 1];
      return new Response(
        JSON.stringify({ ok: true, owner: OWNER, nonce, expiresAt: 1, ttlS: 300 }),
        { status: 200 },
      );
    }
    if (method === "POST") {
      const body = JSON.parse(String(init?.body)) as { message: string; signature: string };
      const nonce = /Nonce: (\S+)/.exec(body.message)?.[1] ?? "";
      seen.push(nonce);
      assert.match(body.message, /^krzysztofpazdyk\.github\.io wants you to sign in/);
      assert.equal(typeof body.signature, "string");
      return new Response(JSON.stringify({ ok: true, enabled: true, phase: "idle" }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ ok: true, enabled: true, phase: "idle", owner: OWNER }), {
      status: 200,
    });
  }) as typeof fetch;
  resetRuntimeConfigForTests();
  const sign = async () => Uint8Array.of(7);
  try {
    assert.equal(await keeperRegister(OWNER, sign), true);
    assert.equal((await keeperRun(false, OWNER, sign)).ok, true);
    assert.equal((await keeperEnable(OWNER, true, sign)).ok, true);
    assert.equal((await keeperDisable(OWNER, sign)).ok, true);
    assert.equal((await keeperPushPrefs({ exclusions: ["OpenAI"] }, OWNER, sign)).ok, true);
    assert.equal(nonceGets, 5);
    assert.deepEqual(seen, nonces);
    assert.equal(new Set(seen).size, 5);
  } finally {
    resetRuntimeConfigForTests();
    globalThis.fetch = previousFetch;
    if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
    else globalThis.window = previousWindow;
    if (previousLocation === undefined) {
      delete (globalThis as { location?: { hostname: string } }).location;
    } else {
      Object.defineProperty(globalThis, "location", { configurable: true, value: previousLocation });
    }
    if (previousKeeper === undefined) delete process.env.NEXT_PUBLIC_KEEPER_URL;
    else process.env.NEXT_PUBLIC_KEEPER_URL = previousKeeper;
    if (previousApi === undefined) delete process.env.NEXT_PUBLIC_DCA_API_URL;
    else process.env.NEXT_PUBLIC_DCA_API_URL = previousApi;
  }
});

test("a failed nonce is not retried and does not fall back to the old message", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  const previousLocation = (globalThis as { location?: { hostname: string } }).location;
  const previousKeeper = process.env.NEXT_PUBLIC_KEEPER_URL;
  const previousApi = process.env.NEXT_PUBLIC_DCA_API_URL;
  delete process.env.NEXT_PUBLIC_KEEPER_URL;
  delete process.env.NEXT_PUBLIC_DCA_API_URL;
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { hostname: "predca.app" },
  });
  let nonceGets = 0;
  let posts = 0;
  let signs = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("config.json")) {
      return new Response(JSON.stringify({ dcaApiUrl: "", keeperUrl: "" }), { status: 200 });
    }
    if (url.includes("/nonce")) {
      nonceGets += 1;
      return new Response(JSON.stringify({ detail: "Too many nonce requests" }), { status: 429 });
    }
    if ((init?.method ?? "GET").toUpperCase() === "POST") posts += 1;
    return new Response("no", { status: 500 });
  }) as typeof fetch;
  resetRuntimeConfigForTests();
  const sign = async () => {
    signs += 1;
    return Uint8Array.of(1);
  };
  try {
    await assert.rejects(fetchKeeperNonce(OWNER), KeeperNonceError);
    const enabled = await keeperEnable(OWNER, true, sign, { exclusions: ["xAI"] });
    const ran = await keeperRun(false, OWNER, sign);
    const disabled = await keeperDisable(OWNER, sign);
    const pushed = await keeperPushPrefs({ exclusions: ["OpenAI"] }, OWNER, sign);
    assert.equal(await keeperRegister(OWNER, sign), false);
    for (const result of [enabled, ran, disabled, pushed]) {
      assert.equal(result.ok, false);
      assert.match(result.error ?? "", /one-time sign-in nonce/);
      assert.equal((result.error ?? "").includes("Predca keeper authorization"), false);
    }
    assert.equal(nonceGets, 6);
    assert.equal(posts, 0);
    assert.equal(signs, 0);
    const src = source("../lib/keeper-client.ts");
    assert.equal(src.includes("Predca keeper authorization"), false);
  } finally {
    resetRuntimeConfigForTests();
    globalThis.fetch = previousFetch;
    if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
    else globalThis.window = previousWindow;
    if (previousLocation === undefined) {
      delete (globalThis as { location?: { hostname: string } }).location;
    } else {
      Object.defineProperty(globalThis, "location", { configurable: true, value: previousLocation });
    }
    if (previousKeeper === undefined) delete process.env.NEXT_PUBLIC_KEEPER_URL;
    else process.env.NEXT_PUBLIC_KEEPER_URL = previousKeeper;
    if (previousApi === undefined) delete process.env.NEXT_PUBLIC_DCA_API_URL;
    else process.env.NEXT_PUBLIC_DCA_API_URL = previousApi;
  }
});
});
