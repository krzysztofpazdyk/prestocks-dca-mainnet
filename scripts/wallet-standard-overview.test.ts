/**
 * Wallet Standard rows in the picker, and overview actions that no longer
 * wait for the removed "Rozumiem" acknowledgement.
 * Offline. No RPC, no Jupiter call, no wallet extension.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import {
  extraInstalledWallets,
  WALLET_STANDARD_INSTALLED,
  type PickerWallet,
} from "../lib/connect-picker";
import {
  armPrivyLogoutForChoice,
  createOnceTask,
  externalWalletChoiceEndsPrivy,
  isExternalWalletName,
  runSwitchAttempt,
  shouldEndPrivySession,
  type ConnectRuntime,
} from "../lib/connect-wallet";
import { guardMainnetBuy } from "../lib/mainnet-buy-guard";
import { emptyExcludeBitmap } from "../lib/mainnet-ix";
import { installSampleRegistry, resetSampleRegistry } from "./sample-registry";

function row(name: string, readyState: string): PickerWallet & { adapter: { name: string; icon: string } } {
  return { adapter: { name, icon: `${name}.png` }, readyState };
}

test("installed standard wallets join the picker once, without Phantom, Solflare, or Privy", () => {
  assert.equal(WALLET_STANDARD_INSTALLED, WalletReadyState.Installed);
  const listed = [
    row("Phantom", WalletReadyState.Installed),
    row("Jupiter", WalletReadyState.Installed),
    row("Backpack", WalletReadyState.Loadable),
    row("Jupiter", WalletReadyState.Installed),
    row("Solflare", WalletReadyState.Installed),
    row("Jupiter Mobile", WalletReadyState.Installed),
    row("Privy", WalletReadyState.Installed),
    row("", WalletReadyState.Installed),
    row("Jupiter Wallet", WalletReadyState.NotDetected),
  ];
  const extras = extraInstalledWallets(listed);
  assert.deepEqual(
    extras.map((item) => item.adapter.name),
    ["Jupiter", "Jupiter Mobile"],
  );
  assert.equal(extras[0]?.adapter.icon, "Jupiter.png");
  assert.equal(extraInstalledWallets([]).length, 0);
});

test("Jupiter connects like an external wallet and ends a Privy session once", async () => {
  assert.equal(isExternalWalletName("Jupiter"), true);
  assert.equal(isExternalWalletName("Backpack"), true);
  assert.equal(isExternalWalletName("Privy"), false);
  assert.equal(isExternalWalletName(null), false);
  assert.equal(externalWalletChoiceEndsPrivy("Jupiter"), true);
  assert.equal(externalWalletChoiceEndsPrivy("Jupiter Mobile"), true);
  assert.equal(externalWalletChoiceEndsPrivy("Privy"), false);
  assert.equal(externalWalletChoiceEndsPrivy(null), false);
  assert.equal(
    shouldEndPrivySession({
      nextName: "Jupiter",
      activeName: "Privy",
      privyAuthenticated: true,
    }),
    true,
  );
  assert.equal(
    shouldEndPrivySession({
      nextName: "Jupiter",
      activeName: "Jupiter",
      privyAuthenticated: false,
    }),
    false,
  );
  assert.equal(
    shouldEndPrivySession({
      nextName: "Privy",
      activeName: "Jupiter",
      privyAuthenticated: true,
    }),
    false,
  );
  assert.equal(
    armPrivyLogoutForChoice({
      nextName: "Jupiter",
      activeName: "Privy",
      privyAuthenticated: true,
    }),
    true,
  );
  assert.equal(
    armPrivyLogoutForChoice({
      nextName: "Privy",
      activeName: "Jupiter",
      privyAuthenticated: true,
    }),
    false,
  );

  const state = {
    selectedName: "Privy" as string | null,
    connected: true,
    connecting: false,
    disconnecting: false,
    targetReady: true,
  };
  let logouts = 0;
  let now = 0;
  const rt: ConnectRuntime = {
    target: "Jupiter",
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    isCancelled: () => false,
    getState: () => ({ ...state }),
    disconnectAdapter: async () => {
      state.connected = false;
    },
    select: (name) => {
      state.selectedName = name;
    },
    connect: async () => {
      if (state.selectedName === "Jupiter") state.connected = true;
    },
  };
  const result = await runSwitchAttempt(rt, {
    logout: createOnceTask(async () => {
      logouts += 1;
    }),
  });
  assert.equal(result, "connected");
  assert.equal(state.selectedName, "Jupiter");
  assert.equal(state.connected, true);
  assert.equal(logouts, 1);
  assert.ok(now < 20_000);
});

test("the picker renders every extra installed wallet and still switches with Privy", () => {
  const button = readFileSync(
    new URL("../components/ConnectWalletButton.tsx", import.meta.url),
    "utf8",
  );
  assert.match(button, /extraInstalledWallets\(job\.wallets\)/);
  assert.match(button, /isExternalWalletName\(job\.target\)/);
  assert.match(button, /isExternalWalletName\(target\)/);
  assert.match(button, /onClick=\{\(\) => choose\(item\.adapter\.name\)\}/);
  assert.doesNotMatch(button, /target !== PHANTOM && target !== SOLFLARE/);
  assert.doesNotMatch(button, /job\.target === PHANTOM \|\| job\.target === SOLFLARE/);
});

function sliceFn(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${start} .. ${end}`);
  return source.slice(from, to);
}

test("overview deposits and purchases do not wait for a risk acknowledgement", () => {
  const overview = readFileSync(
    new URL("../components/OverviewView.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(overview.includes("readRiskAck"), false);
  assert.equal(overview.includes("BetaBanner"), false);
  assert.equal(overview.includes("MainnetPanels"), false);
  assert.equal(overview.includes("mainnet.risksNeedAck"), false);
  assert.equal(overview.includes("mainnet.risksAck"), false);

  const purchase = sliceFn(overview, "async function handlePurchase", "const depositPresentation");
  assert.equal(purchase.includes("readRiskAck"), false);
  assert.equal(purchase.includes("riskAck"), false);
  assert.match(purchase, /predca\.simulateBuy\(tokenNames\)/);

  for (const [start, end] of [
    ["async function submitDeposit", "async function submitWithdraw"],
    ["async function submitWithdraw", "async function handlePurchase"],
  ] as const) {
    const body = sliceFn(overview, start, end);
    assert.equal(body.includes("readRiskAck"), false, start);
    assert.equal(body.includes("riskAck"), false, start);
  }

  const hook = readFileSync(new URL("../lib/hooks/usePredca.ts", import.meta.url), "utf8");
  assert.equal(hook.includes("readRiskAck"), false);
  const submit = sliceFn(hook, "async function submitMainnetBuy", "async function signMainnetBuy");
  const sign = sliceFn(hook, "async function signMainnetBuy", "async function activateTokens");
  assert.match(submit, /riskAck:\s*true/);
  assert.match(sign, /riskAck:\s*true/);
  assert.equal(submit.includes("readRiskAck"), false);
  assert.equal(sign.includes("readRiskAck"), false);

  installSampleRegistry();
  try {
    const names = ["Anthropic", "OpenAI", "SpaceX"];
    const prices = Object.fromEntries(names.map((name) => [name, 2]));
    const base = {
      priceSource: "live",
      pricesByName: prices,
      excludeBitmap: emptyExcludeBitmap(),
      prefNames: [] as string[],
      requestedNames: names,
      mode: "buy" as const,
      card: null,
    };
    const blocked = guardMainnetBuy({ ...base, riskAck: false });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.reason, "risk");
    const bought = guardMainnetBuy({ ...base, riskAck: true });
    assert.equal(bought.ok, true);
    if (bought.ok) assert.deepEqual(bought.names, names);
  } finally {
    resetSampleRegistry();
  }
});
