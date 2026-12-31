import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { nextAutoBuyEnabled } from "../lib/keeper-enabled";
import {
  KEEPER_SESSION_PREFIX,
  clearStatusAuthCache,
  keeperGetPrefs,
  keeperLoginStatus,
  keeperStatus,
  type KeeperSignFn,
} from "../lib/keeper-client";
import { resetRuntimeConfigForTests } from "../lib/runtime-config";

const OWNER = "ownerA";
const OTHER = "ownerB";
const SECRET = "ZZSECRETVALUEZZ";
const TOKEN = "sess-token-not-secret-field";

const localStore = new Map<string, string>();
const sessionStore = new Map<string, string>();

function makeStorage(store: Map<string, string>) {
  return {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function installStorage(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: makeStorage(localStore),
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: makeStorage(sessionStore),
  });
  if (typeof globalThis.window === "undefined") {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
  }
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { hostname: "predca.app" },
  });
}

function sessionKey(owner: string): string {
  return `${KEEPER_SESSION_PREFIX}${owner}`;
}

function writeSession(owner: string, token: string): void {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  sessionStorage.setItem(
    sessionKey(owner),
    JSON.stringify({ token, expiresAt, owner }),
  );
}

type Captured = { url: string; method: string; headers: string; body: string };

function headerText(headers: HeadersInit | undefined): string {
  if (!headers) return "";
  if (headers instanceof Headers) {
    return [...headers.entries()].map(([name, value]) => `${name}:${value}`).join("\n");
  }
  if (Array.isArray(headers)) {
    return headers.map(([name, value]) => `${name}:${value}`).join("\n");
  }
  return Object.entries(headers)
    .map(([name, value]) => `${name}:${String(value)}`)
    .join("\n");
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function withFetch(
  respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
  run: (calls: Captured[]) => Promise<void>,
): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousKeeper = process.env.NEXT_PUBLIC_KEEPER_URL;
  const previousApi = process.env.NEXT_PUBLIC_DCA_API_URL;
  delete process.env.NEXT_PUBLIC_KEEPER_URL;
  delete process.env.NEXT_PUBLIC_DCA_API_URL;
  const calls: Captured[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: headerText(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    if (url.includes("config.json")) {
      return jsonResponse(200, { dcaApiUrl: "", keeperUrl: "" });
    }
    return respond(url, init);
  }) as typeof fetch;
  resetRuntimeConfigForTests();
  try {
    await run(calls);
  } finally {
    resetRuntimeConfigForTests();
    globalThis.fetch = previousFetch;
    if (previousKeeper === undefined) delete process.env.NEXT_PUBLIC_KEEPER_URL;
    else process.env.NEXT_PUBLIC_KEEPER_URL = previousKeeper;
    if (previousApi === undefined) delete process.env.NEXT_PUBLIC_DCA_API_URL;
    else process.env.NEXT_PUBLIC_DCA_API_URL = previousApi;
  }
}

function statusCalls(calls: Captured[]): Captured[] {
  return calls.filter((call) => call.url.includes("/status"));
}

function bearer(call: Captured): boolean {
  return /authorization:\s*bearer\s+/i.test(call.headers);
}

function statusBody(
  owner: string,
  extra: Record<string, unknown> = {},
  expiresInS = 3600,
): Record<string, unknown> {
  return {
    ok: true,
    enabled: true,
    owner,
    phase: "idle",
    hasJevKey: true,
    sessionToken: TOKEN,
    sessionExpiresAt: Math.floor(Date.now() / 1000) + expiresInS,
    prefs: {
      exclusions: ["OpenAI"],
      deadlines_unimportant: false,
      premiums_matter: true,
      buy_despite_ipo: false,
    },
    ...extra,
  };
}

function respondStatus(url: string, init: RequestInit | undefined): Response {
  if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "POST" && url.includes("/status")) {
    const posted = JSON.parse(String(init?.body ?? "{}")) as { owner?: string };
    return jsonResponse(200, statusBody(posted.owner || OWNER));
  }
  if (method === "GET" && url.includes("/status?")) {
    const owner = new URL(url).searchParams.get("owner") || OWNER;
    return jsonResponse(200, statusBody(owner));
  }
  return jsonResponse(404, { ok: false });
}

describe("signed-in keeper status", { concurrency: false }, () => {
  beforeEach(() => {
    localStore.clear();
    sessionStore.clear();
    installStorage();
    clearStatusAuthCache();
  });

  afterEach(() => {
    clearStatusAuthCache();
  });

  test("a silent read without a session sends nothing and does not sign", async () => {
    let signs = 0;
    const sign: KeeperSignFn = async () => {
      signs += 1;
      return Uint8Array.of(signs);
    };
    await withFetch(respondStatus, async (calls) => {
      const missing = await keeperStatus("  ");
      assert.equal(missing.error, "wallet_required");
      const silent = await keeperStatus(undefined);
      assert.equal(silent.error, "wallet_required");
      const status = await keeperStatus(OWNER);
      assert.equal(status.ok, false);
      assert.equal(status.error, "session_required");
      assert.equal(typeof status.enabled, "undefined");
      assert.equal(nextAutoBuyEnabled(null, status, OWNER), null);
      const prefs = await keeperGetPrefs(OWNER);
      assert.equal(prefs.ok, false);
      assert.equal(prefs.error, "session_required");
      assert.equal(statusCalls(calls).length, 0);
      assert.equal(calls.some((call) => call.url.includes("/public/status")), false);
      assert.equal(signs, 0);
      void sign;
    });
  });

  test("login signs once and later polls reuse the bearer session", async () => {
    let signs = 0;
    const sign: KeeperSignFn = async (message) => {
      signs += 1;
      const text = new TextDecoder().decode(message);
      assert.match(text, /action:status/);
      return Uint8Array.of(signs);
    };
    await withFetch(respondStatus, async (calls) => {
      const status = await keeperLoginStatus(OWNER, sign);
      assert.equal(signs, 1);
      assert.equal(status.ok, true);
      assert.equal(status.enabled, true);
      assert.equal(status.hasJevKey, true);
      assert.deepEqual(status.prefs?.exclusions, ["OpenAI"]);
      assert.equal(JSON.stringify(status).includes(TOKEN), false);
      assert.equal(nextAutoBuyEnabled(null, status, OWNER), true);
      const prefs = await keeperGetPrefs(OWNER);
      assert.equal(prefs.ok, true);
      assert.equal(prefs.hasJevKey, true);
      assert.equal(signs, 1);
      const posts = calls.filter((call) => call.method === "POST" && call.url.includes("/status"));
      const gets = calls.filter((call) => call.method === "GET" && call.url.includes("/status?"));
      assert.equal(posts.length, 1);
      assert.equal(gets.length, 1);
      assert.equal(bearer(gets[0]), true);
      assert.equal(gets[0].headers.includes(TOKEN), true);
      assert.equal(calls.some((call) => call.url.includes("/public/status")), false);
      assert.equal(localStore.size, 0);
      assert.equal(sessionStore.size, 0);
    });
  });

  test("concurrent logins open one wallet prompt", async () => {
    let signs = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sign: KeeperSignFn = async () => {
      signs += 1;
      await gate;
      return Uint8Array.of(signs);
    };
    await withFetch(respondStatus, async (calls) => {
      const first = keeperLoginStatus(OWNER, sign);
      const second = keeperLoginStatus(OWNER, sign);
      release();
      const [a, b] = await Promise.all([first, second]);
      assert.equal(signs, 1);
      assert.equal(a.ok, true);
      assert.equal(b.ok, true);
      assert.equal(
        calls.filter((call) => call.method === "POST" && call.url.includes("/status")).length,
        1,
      );
    });
  });

  test("a rejected signature stays logged out and does not post", async () => {
    let signs = 0;
    const sign: KeeperSignFn = async () => {
      signs += 1;
      throw new Error("User rejected the request.");
    };
    await withFetch(respondStatus, async (calls) => {
      const status = await keeperLoginStatus(OWNER, sign);
      assert.equal(signs, 1);
      assert.match(status.error ?? "", /^sign_rejected:/);
      assert.equal(typeof status.enabled, "undefined");
      assert.equal(nextAutoBuyEnabled(true, status, OWNER), true);
      assert.equal(calls.some((call) => call.method === "POST"), false);
      const again = await keeperStatus(OWNER);
      assert.equal(again.error, "session_required");
      assert.equal(signs, 1);
      assert.equal(statusCalls(calls).filter((call) => !call.url.includes("/nonce")).length, 0);
    });
  });

  test("401 and 403 return to logged out without another prompt", async () => {
    let signs = 0;
    const sign: KeeperSignFn = async () => {
      signs += 1;
      return Uint8Array.of(1);
    };
    let mode: "ok" | "401" | "403" = "ok";
    await withFetch(
      (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") return jsonResponse(200, statusBody(OWNER));
        if (mode === "401") {
          return jsonResponse(401, { ok: false, enabled: false, owner: OTHER, jev_key: SECRET });
        }
        return jsonResponse(403, { ok: false, enabled: true, owner: OTHER, jev_key: SECRET });
      },
      async () => {
        const logged = await keeperLoginStatus(OWNER, sign);
        assert.equal(logged.ok, true);
        mode = "401";
        const denied = await keeperStatus(OWNER);
        assert.equal(denied.error, "session_required");
        assert.equal(JSON.stringify(denied).includes(SECRET), false);
        assert.equal(typeof denied.enabled, "undefined");
        const quiet = await keeperStatus(OWNER);
        assert.equal(quiet.error, "session_required");
        assert.equal(signs, 1);
        const relog = await keeperLoginStatus(OWNER, sign);
        assert.equal(relog.ok, true);
        assert.equal(signs, 2);
        mode = "403";
        const forbidden = await keeperStatus(OWNER);
        assert.equal(forbidden.ok, false);
        assert.equal(forbidden.error, undefined);
        assert.equal(typeof forbidden.enabled, "undefined");
        assert.equal(JSON.stringify(forbidden).includes(SECRET), false);
        assert.equal(JSON.stringify(forbidden).includes(OTHER), false);
        const after = await keeperStatus(OWNER);
        assert.equal(after.error, "session_required");
        assert.equal(signs, 2);
      },
    );
  });

  test("an expired session does not send the old token", async () => {
    const sign: KeeperSignFn = async () => Uint8Array.of(1);
    let gets = 0;
    await withFetch(
      (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") return jsonResponse(200, statusBody(OWNER, {}, 30));
        gets += 1;
        return jsonResponse(200, statusBody(OWNER, {}, -30));
      },
      async (calls) => {
        const logged = await keeperLoginStatus(OWNER, sign);
        assert.equal(logged.ok, true);
        const refreshed = await keeperStatus(OWNER);
        assert.equal(refreshed.ok, true);
        assert.equal(gets, 1);
        const expired = await keeperStatus(OWNER);
        assert.equal(expired.error, "session_required");
        assert.equal(gets, 1);
        assert.equal(
          calls.filter((call) => call.method === "GET" && call.url.includes("/status?")).length,
          1,
        );
      },
    );
  });

  test("a late login after logout is discarded", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sign: KeeperSignFn = async () => Uint8Array.of(4);
    await withFetch(
      async (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") {
          await gate;
          return jsonResponse(200, statusBody(OWNER, { enabled: true, jev_key: SECRET }));
        }
        return jsonResponse(500, { ok: false });
      },
      async () => {
        const pending = keeperLoginStatus(OWNER, sign);
        await new Promise((resolve) => setTimeout(resolve, 20));
        clearStatusAuthCache();
        release();
        const late = await pending;
        assert.equal(late.ok, false);
        assert.equal(late.error, "session_required");
        assert.equal(JSON.stringify(late).includes(SECRET), false);
        const status = await keeperStatus(OWNER);
        assert.equal(status.error, "session_required");
      },
    );
  });

  test("switching wallets drops the previous session and a late read", async () => {
    const sign: KeeperSignFn = async () => Uint8Array.of(3);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holdGets = false;
    await withFetch(
      async (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") {
          const posted = JSON.parse(String(init?.body ?? "{}")) as { owner?: string };
          const owner = posted.owner || OWNER;
          return jsonResponse(
            200,
            statusBody(owner, { enabled: owner === OWNER, phase: owner === OWNER ? "idle" : "off" }),
          );
        }
        const owner = new URL(url).searchParams.get("owner") || "";
        if (holdGets && owner === OWNER) {
          await gate;
          return jsonResponse(200, statusBody(OWNER, { enabled: true, jev_key: SECRET, phase: "idle" }));
        }
        return jsonResponse(200, statusBody(owner, { enabled: false, phase: "off" }));
      },
      async () => {
        const first = await keeperLoginStatus(OWNER, sign);
        assert.equal(first.enabled, true);
        holdGets = true;
        const late = keeperStatus(OWNER);
        await new Promise((resolve) => setTimeout(resolve, 20));
        clearStatusAuthCache(OWNER);
        release();
        const stale = await late;
        assert.equal(stale.ok, false);
        assert.equal(JSON.stringify(stale).includes(SECRET), false);
        const second = await keeperLoginStatus(OTHER, sign);
        assert.equal(second.owner, OTHER);
        assert.equal(second.enabled, false);
        const underB = await keeperStatus(OTHER);
        assert.equal(underB.owner, OTHER);
        assert.equal(underB.enabled, false);
        const underA = await keeperStatus(OWNER);
        assert.equal(underA.error, "session_required");
        assert.equal(typeof underA.enabled, "undefined");
      },
    );
  });

  test("a signed-in payload drops secrets and a mismatched owner", async () => {
    const sign: KeeperSignFn = async () => Uint8Array.of(1);
    let mismatch = false;
    await withFetch(
      (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") {
          return jsonResponse(
            200,
            statusBody(OWNER, {
              jev_key: SECRET,
              typesafe_key: SECRET,
              rpc: `https://rpc.example/?api-key=${SECRET}`,
              port: 8792,
              prefs: {
                exclusions: ["OpenAI"],
                premiums_matter: true,
                typesafe_key: SECRET,
              },
              error: `rpc failed https://rpc.example/?api-key=${SECRET}`,
            }),
          );
        }
        if (mismatch) return jsonResponse(200, statusBody(OTHER, { jev_key: SECRET, enabled: false }));
        return jsonResponse(404, { ok: false, enabled: false, jev_key: SECRET });
      },
      async () => {
        const status = await keeperLoginStatus(OWNER, sign);
        const blob = JSON.stringify(status);
        assert.equal(blob.includes(SECRET), false);
        assert.equal(blob.includes(TOKEN), false);
        assert.equal(blob.includes("https://"), false);
        assert.equal(status.hasJevKey, true);
        assert.equal(
          (status.prefs as { typesafe_key?: string } | undefined)?.typesafe_key,
          undefined,
        );
        const missing = await keeperStatus(OWNER);
        assert.equal(missing.error, "public_status_unavailable");
        assert.equal(typeof missing.enabled, "undefined");
        assert.equal(nextAutoBuyEnabled(null, missing, OWNER), null);
        mismatch = true;
        const other = await keeperStatus(OWNER);
        assert.equal(other.ok, false);
        assert.equal(typeof other.enabled, "undefined");
        assert.equal(JSON.stringify(other).includes(OTHER), false);
        assert.equal(JSON.stringify(other).includes(SECRET), false);
      },
    );
  });

  test("404, 502, and a dead keeper stay unknown", async () => {
    const sign: KeeperSignFn = async () => Uint8Array.of(1);
    let kind: "404" | "502" | "throw" = "404";
    await withFetch(
      (url, init) => {
        if (url.includes("/nonce")) return jsonResponse(200, { ok: true, nonce: "nonce-1" });
        if ((init?.method ?? "GET").toUpperCase() === "POST") return jsonResponse(200, statusBody(OWNER));
        if (kind === "throw") throw new Error("offline");
        if (kind === "502") {
          return jsonResponse(502, { ok: false, enabled: false, error: SECRET, rpc: SECRET });
        }
        return jsonResponse(404, { ok: false, enabled: false, jev_key: SECRET });
      },
      async () => {
        await keeperLoginStatus(OWNER, sign);
        const missing = await keeperStatus(OWNER);
        assert.equal(missing.error, "public_status_unavailable");
        assert.equal(typeof missing.enabled, "undefined");
        assert.equal(JSON.stringify(missing).includes(SECRET), false);
        kind = "502";
        const down = await keeperStatus(OWNER);
        assert.equal(down.error, "keeper_unreachable");
        assert.equal(typeof down.enabled, "undefined");
        assert.equal(JSON.stringify(down).includes(SECRET), false);
        kind = "throw";
        const offline = await keeperStatus(OWNER);
        assert.equal(offline.error, "keeper_unreachable");
        assert.equal(nextAutoBuyEnabled(null, offline, OWNER), null);
      },
    );
  });

  test("leftover stored tokens are deleted and never sent", async () => {
    writeSession(OWNER, SECRET);
    writeSession(OTHER, SECRET);
    localStorage.setItem(sessionKey(OWNER), SECRET);
    localStorage.setItem("unrelated", "keep");
    const read = localStorage.getItem.bind(localStorage);
    localStorage.getItem = (key: string) => {
      if (key.startsWith(KEEPER_SESSION_PREFIX)) {
        throw new Error("legacy session key was read");
      }
      return read(key);
    };
    const sign: KeeperSignFn = async () => Uint8Array.of(1);
    await withFetch(respondStatus, async (calls) => {
      const before = await keeperStatus(OWNER);
      assert.equal(before.error, "session_required");
      assert.equal(sessionStorage.getItem(sessionKey(OWNER)), null);
      assert.equal(localStore.has(sessionKey(OWNER)), false);
      assert.equal(localStore.get("unrelated"), "keep");
      const status = await keeperLoginStatus(OWNER, sign);
      assert.equal(status.ok, true);
      assert.equal(
        calls.some((call) => call.headers.includes(SECRET) || call.url.includes(SECRET)),
        false,
      );
      clearStatusAuthCache(OWNER);
      writeSession(OWNER, SECRET);
      writeSession(OTHER, SECRET);
      clearStatusAuthCache();
      assert.equal(sessionStorage.getItem(sessionKey(OWNER)), null);
      assert.equal(sessionStorage.getItem(sessionKey(OTHER)), null);
      const after = await keeperStatus(OWNER);
      assert.equal(after.error, "session_required");
    });
  });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

test("automatic reads stay silent and the public route is gone", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const auto = readFileSync(new URL("../lib/hooks/useAutoWeeklyBuy.tsx", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../components/SettingsView.tsx", import.meta.url), "utf8");
  const client = readFileSync(new URL("../lib/keeper-client.ts", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
  assert.equal(auto.includes("keeperStatus(ownerKey)"), true);
  assert.equal(auto.includes("keeperStatus(wallet)"), true);
  assert.equal(settings.includes("keeperStatus(wallet)"), true);
  assert.equal(auto.includes("keeperLoginStatus"), true);
  assert.equal(settings.includes("keeperLoginStatus"), true);
  assert.equal(settings.includes("settings.keeperLogin"), true);
  assert.equal(auto.includes("interactive: true"), false);
  assert.equal(settings.includes("interactive: true"), false);
  assert.equal(layout.includes("KeeperSessionSignPrompt"), false);
  assert.equal(auto.includes("POST /status"), false);
  assert.equal(auto.includes("POST /session"), false);
  assert.equal(client.includes("/public/status"), false);
  assert.equal(client.includes("keeperPublicStatus"), false);
  const effectStart = auto.indexOf("if (isMainnetCluster()) return;");
  const effect = auto.slice(effectStart, auto.indexOf("const setEnabled = useCallback"));
  assert.equal(effect.includes("keeperLoginStatus"), false);
  assert.match(effect, /keeperStatus\(ownerKey\)/);
  const hydrateEnd = settings.indexOf("setHydratedOwner(ownerKeyAtStart)");
  const statusAt = settings.indexOf("keeperStatus(wallet)");
  const hydrate = settings.slice(settings.lastIndexOf("if (!keeperLoggedIn)", statusAt), hydrateEnd);
  assert.match(hydrate, /if \(!keeperLoggedIn\)/);
  assert.ok(hydrate.indexOf("if (!keeperLoggedIn)") < hydrate.indexOf("keeperStatus(wallet)"));
  assert.match(hydrate, /if \(!status\.ok\) return/);
  for (const file of [...walk(`${root}/lib`), ...walk(`${root}/components`), ...walk(`${root}/app`)]) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("/public/status"), false, file);
    assert.equal(text.includes("keeperPublicStatus"), false, file);
  }
});
