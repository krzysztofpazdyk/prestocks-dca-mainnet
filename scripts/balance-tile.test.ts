/**
 * Vault and wallet USDC show $0.00 after a successful zero or missing account.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { settledBalanceText } from "../lib/balance-tile";
import { translate } from "../lib/i18n";

function money(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

test("a settled zero or a missing account is $0.00", () => {
  assert.equal(settledBalanceText(0, true, money), "$0.00");
  assert.equal(settledBalanceText(null, true, money), "$0.00");
  assert.equal(settledBalanceText(12.5, true, money), "$12.50");
  assert.equal(settledBalanceText(null, false, money), "—");
  assert.equal(settledBalanceText(0, false, money), "$0.00");
  assert.equal(settledBalanceText(4, false, money), "$4.00");
});

test("Overview uses the settled tile for Vault and wallet USDC only", () => {
  const overview = readFileSync(
    new URL("../components/OverviewView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(overview, /settledBalanceText\(vaultStat, balanceSettled, formatUsd\)/);
  assert.match(overview, /settledBalanceText\(displayOwnerUsdc, balanceSettled/);
  assert.match(overview, /predca\.status === "ready" \|\| predca\.status === "no_config"/);
  assert.match(overview, /t\("predca\.ataReserveHint"\)/);
  assert.match(overview, /fmtTile\(displaySol, 4\)/);
  assert.equal(translate("en", "tx.ok.rent_cap"), "Saved the rent cap on-chain.");
  assert.equal(translate("pl", "tx.ok.rent_cap"), "Zapisano limit rentu on-chain.");
  assert.match(
    translate("en", "predca.ataReserveHint"),
    /0\.083 USDC/,
  );
});
