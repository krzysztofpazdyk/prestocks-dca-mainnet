/**
 * One gate for every mainnet buy path (buy now and retry).
 * A failed gate returns a message and does not build or sign.
 */

import { mintExcluded, proposeMainnetTrio } from "@/lib/exclude-flags";
import { translate } from "@/lib/i18n";
import { missingLegs, type RunSnap } from "@/lib/owner-buy";
import { RUN_STATUS_OPEN } from "@/lib/mainnet-card";
import { emptyExcludeBitmap } from "@/lib/mainnet-ix";
import { isActiveMint, mintForName, nameForMint, tokenByCanonical } from "@/lib/token-registry";

const ORIGIN_MANUAL = 2;

export type MainnetBuyMode = "buy" | "retry";

export type MainnetGuardInput = {
  riskAck: boolean;
  /** `unavailable` blocks. A live or in-memory Jupiter read does not. */
  priceSource: string;
  /** Live Jupiter `usdPrice` by token name. Null is a missing price. */
  pricesByName: Readonly<Record<string, number | null | undefined>>;
  excludeBitmap: Uint8Array;
  prefNames: readonly string[];
  requestedNames: readonly string[];
  mode: MainnetBuyMode;
  card: RunSnap | null;
  locale?: "pl" | "en";
};

export type MainnetGuardOk = {
  ok: true;
  names: string[];
  mints: string[];
};

export type MainnetGuardReject = {
  ok: false;
  reason: "risk" | "price" | "excluded" | "inactive" | "mints" | "no-run";
  message: string;
};

function text(locale: "pl" | "en", pl: string, en: string): string {
  return locale === "en" ? en : pl;
}

/** Open manual run with at least one leg still empty. No age check. */
export function openManualRetry(card: RunSnap | null): boolean {
  if (!card || !card.hasRun || card.runStatus !== RUN_STATUS_OPEN) return false;
  if (card.runOrigin !== ORIGIN_MANUAL) return false;
  if (card.runMints.length !== 3) return false;
  return missingLegs(card.legsDone).length > 0;
}

function namesFromMints(mints: readonly string[]): string[] | null {
  const names: string[] = [];
  for (const mint of mints) {
    const name = nameForMint(mint);
    if (!name) return null;
    names.push(name);
  }
  return names;
}

function inactiveReject(locale: "pl" | "en"): MainnetGuardReject {
  return {
    ok: false,
    reason: "inactive",
    message: translate(locale, "mainnet.buy.inactive"),
  };
}

/**
 * Buy-now uses the requested names after exclusions.
 * Retry ignores `requestedNames` and uses the open run's mints.
 */
export function guardMainnetBuy(input: MainnetGuardInput): MainnetGuardOk | MainnetGuardReject {
  const locale = input.locale ?? "pl";
  if (!input.riskAck) {
    return {
      ok: false,
      reason: "risk",
      message: text(
        locale,
        "Zaznacz „Rozumiem” przy ryzykach, zanim kupisz.",
        "Tick “I understand” on the risks before you buy.",
      ),
    };
  }

  if (input.mode === "retry") {
    if (!openManualRetry(input.card) || !input.card) {
      return {
        ok: false,
        reason: "no-run",
        message: text(
          locale,
          "Nie ma otwartego zakupu do dokończenia.",
          "There is no open purchase to finish.",
        ),
      };
    }
    const mints = [...input.card.runMints];
    const names = namesFromMints(mints);
    if (!names || new Set(mints).size !== 3) {
      return {
        ok: false,
        reason: "mints",
        message: text(locale, "Potrzebne są trzy różne tokeny.", "Three different tokens are required."),
      };
    }
    const buying = missingLegs(input.card.legsDone).map((leg) => ({
      name: names[leg],
      mint: mints[leg],
    }));
    if (buying.some((row) => !isActiveMint(row.mint))) {
      return inactiveReject(locale);
    }
    if (buying.some((row) => mintExcluded(row.mint, input.excludeBitmap, input.prefNames))) {
      return {
        ok: false,
        reason: "excluded",
        message: text(
          locale,
          "Wykluczony token nie wchodzi do zakupu.",
          "An excluded token cannot be bought.",
        ),
      };
    }
    if (input.priceSource === "unavailable" || buying.some((row) => input.pricesByName[row.name] == null)) {
      return {
        ok: false,
        reason: "price",
        message: text(locale, "Cena niedostępna", "Price unavailable"),
      };
    }
    return { ok: true, names, mints };
  }

  const bitmap = input.excludeBitmap ?? emptyExcludeBitmap();
  if (input.requestedNames.some((name) => {
    const token = tokenByCanonical(name);
    return token != null && !token.active;
  })) {
    return inactiveReject(locale);
  }
  const proposed = proposeMainnetTrio(input.requestedNames, bitmap, input.prefNames);
  if (input.requestedNames.some((name) => {
    const mint = mintForName(name);
    return mint != null && mintExcluded(mint, bitmap, input.prefNames);
  })) {
    return {
      ok: false,
      reason: "excluded",
      message: text(
        locale,
        "Wykluczony token nie wchodzi do zakupu.",
        "An excluded token cannot be bought.",
      ),
    };
  }
  if (proposed.length !== 3) {
    return {
      ok: false,
      reason: "mints",
      message: text(locale, "Potrzebne są trzy różne tokeny.", "Three different tokens are required."),
    };
  }
  const mints = proposed.map((name) => mintForName(name)).filter((mint): mint is string => mint != null);
  if (input.priceSource === "unavailable" || proposed.some((name) => input.pricesByName[name] == null)) {
    return {
      ok: false,
      reason: "price",
      message: text(locale, "Cena niedostępna", "Price unavailable"),
    };
  }
  return { ok: true, names: proposed, mints };
}
