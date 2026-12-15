/**
 * Toast after saving the rent cap, and copy for the time-growing price limit.
 * Offline. No devnet or mainnet transaction is sent.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { translate } from "../lib/i18n";
import { priceLimitAlert } from "../lib/price-limit";
import {
  DUPLICATE_GUARD_KINDS,
  readPendingRecords,
  writePendingRecord,
  type PendingTxRecord,
  type StorageLike,
} from "../lib/pending-tx";

const OWNER = "Owner111111111111111111111111111111111111111";

const PL_6029 =
  "Cena przekroczyła limit od poprzedniego zakupu tego tokenu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu).";
const EN_6029 =
  "Price exceeded the limit since the previous buy of this token (+55%, growing by another 55% for each full day without a buy).";

function memStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test("rent cap success copy stays separate from the token list", () => {
  assert.equal(translate("pl", "tx.ok.rent_cap"), "Zapisano limit rentu on-chain.");
  assert.equal(translate("en", "tx.ok.rent_cap"), "Saved the rent cap on-chain.");
  assert.equal(translate("pl", "tx.kind.rent_cap"), "zmiana limitu rentu");
  assert.equal(translate("en", "tx.kind.rent_cap"), "rent cap change");
  assert.equal(translate("pl", "tx.ok.admin"), "Zapisano zmianę listy tokenów on-chain.");
  assert.equal(translate("en", "tx.ok.admin"), "Saved the token list change on-chain.");
  assert.equal(translate("pl", "tx.kind.admin"), "zmiana listy tokenów");
  assert.equal(translate("en", "tx.kind.admin"), "token list change");
});

test("price limit copy describes the extra 55 percent per full day", () => {
  assert.equal(
    translate("pl", "mainnet.skip.price_limit"),
    "cena wzrosła ponad limit od poprzedniego zakupu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu), zakup wstrzymany",
  );
  assert.equal(
    translate("en", "mainnet.skip.price_limit"),
    "the price rose above the limit since the previous buy (+55%, growing by another 55% for each full day without a buy), purchase paused",
  );
  assert.equal(translate("pl", "mainnet.buy.6029"), PL_6029);
  assert.equal(translate("en", "mainnet.buy.6029"), EN_6029);
  assert.equal(translate("pl", "auto.error.predca.6029"), PL_6029);
  assert.equal(translate("en", "auto.error.predca.6029"), EN_6029);

  const entry = { attemptPriceE9: "1550000000", refPriceE9: "1000000000", ts: 1_700_000_000 };
  const pl = priceLimitAlert({ token: "Crusoe", entry, locale: "pl" });
  const en = priceLimitAlert({ token: "Crusoe", entry, locale: "en" });
  assert.ok(pl && en);
  assert.match(pl.rest, /limit \+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu/);
  assert.match(en.rest, /limit \+55%, growing by another 55% for each full day without a buy/);
  assert.match(pl.rest, /Zakup ręczny tego tokenu nie ma limitu i ustawia nową cenę odniesienia\./);
  assert.match(en.rest, /A manual buy of this token has no limit and sets a new reference price\./);
});

test("a stored rent_cap pending record is read back and stays outside the duplicate guard", () => {
  const now = 1_000_000;
  const storage = memStorage();
  const rec: PendingTxRecord = {
    signature: `9${"5".repeat(87)}`.slice(0, 88),
    owner: OWNER,
    kind: "rent_cap",
    amountUsd: null,
    createdAtMs: now,
    expiryBlockHeight: 999,
    expiredAtError: false,
  };
  writePendingRecord(storage, rec);
  const rows = readPendingRecords(storage, OWNER, now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.kind, "rent_cap");
  assert.equal(DUPLICATE_GUARD_KINDS.has("rent_cap"), false);
  assert.equal(DUPLICATE_GUARD_KINDS.has("admin"), false);
});
