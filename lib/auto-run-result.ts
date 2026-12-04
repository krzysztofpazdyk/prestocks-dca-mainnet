/**
 * Texts for the last automatic purchase. The card counts what was bought.
 * lastPass only supplies skip reasons and an optional rent amount.
 */

import { formatWarsawWhen } from "@/lib/auto-weekly-buy";
import { autoIntervalMs, type BetaFlag } from "@/lib/beta-limits";
import { translate } from "@/lib/i18n";
import type { LastPass } from "@/lib/keeper-client";
import { RUN_STATUS_PARTIAL } from "@/lib/mainnet-card";
import { nameForMint } from "@/lib/universe";

const ORIGIN_AUTO = 1;

const SKIP_REASONS = new Set([
  "no_direct_route",
  "slippage",
  "quote_deviation",
  "jupiter_route_failed",
  "owner_ata_missing",
  "vault_low",
  "tx_too_large",
  "mint_not_allowed",
  "unconfirmed",
  "rpc_error",
  "superseded",
  "price_limit",
]);

export type AutoRunCard = {
  hasRun: boolean;
  runStatus: number;
  runOrigin: number;
  runMints: readonly string[];
  legsDone: number;
  legRentUsdc?: readonly number[];
};

export type AutoRunView = {
  noneHeadline: string | null;
  partialHeadline: string | null;
  skipped: string[];
  vaultNote: string | null;
  manualNote: string | null;
  rentLines: string[];
};

export function skipReasonText(reason: string | null, locale: "pl" | "en"): string {
  if (reason && SKIP_REASONS.has(reason)) return translate(locale, `mainnet.skip.${reason}`);
  return translate(locale, "mainnet.skip.unknown");
}

/** µUSDC as a trimmed decimal. Polish uses a comma. Zero and negatives are hidden. */
export function formatRentUsdc(micro: number, locale: "pl" | "en"): string | null {
  if (!Number.isSafeInteger(micro) || micro <= 0) return null;
  const whole = Math.trunc(micro / 1_000_000);
  const frac = micro % 1_000_000;
  if (frac === 0) return String(whole);
  const digits = frac.toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${locale === "en" ? "." : ","}${digits}`;
}

function doneCount(legsDone: number): number {
  let done = 0;
  for (let leg = 0; leg < 3; leg++) {
    if ((legsDone & (1 << leg)) !== 0) done += 1;
  }
  return done;
}

function tokenName(mint: string, locale: "pl" | "en"): string {
  return nameForMint(mint) ?? translate(locale, "mainnet.tokenFallback");
}

function noneReason(lastPass: LastPass, locale: "pl" | "en"): string {
  const reasons = lastPass.legs
    .filter((leg) => leg.status === "skipped")
    .map((leg) => leg.reason)
    .filter((reason): reason is string => reason != null && SKIP_REASONS.has(reason));
  if (reasons.length > 0 && reasons.every((reason) => reason === reasons[0])) {
    return skipReasonText(reasons[0], locale);
  }
  return skipReasonText(null, locale);
}

function rentMicro(card: AutoRunCard, lastPass: LastPass | null, index: number, mint: string): number {
  const fromCard = card.legRentUsdc?.[index] ?? 0;
  if (Number.isSafeInteger(fromCard) && fromCard > 0) return fromCard;
  const leg = lastPass?.legs.find((row) => row.mint === mint);
  if (!leg?.rentUsdc || !/^[0-9]+$/.test(leg.rentUsdc)) return 0;
  const parsed = Number(leg.rentUsdc);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function describeAutoRun(input: {
  card: AutoRunCard | null;
  lastPass: LastPass | null;
  locale: "pl" | "en";
  nextAtMs?: number | null;
  /** Omitted keeps the full-mode interval. The panel passes the chain flag. */
  beta?: BetaFlag;
}): AutoRunView {
  const locale = input.locale;
  const card = input.card;
  const lastPass = input.lastPass;
  const empty: AutoRunView = {
    noneHeadline: null,
    partialHeadline: null,
    skipped: [],
    vaultNote: null,
    manualNote: null,
    rentLines: [],
  };

  if (lastPass?.outcome === "none") {
    const whenMs =
      typeof input.nextAtMs === "number" && Number.isFinite(input.nextAtMs)
        ? input.nextAtMs
        : lastPass.ts != null
          ? lastPass.ts + autoIntervalMs(input.beta ?? false)
          : null;
    empty.noneHeadline = translate(locale, "mainnet.autoNone", {
      reason: noneReason(lastPass, locale),
      when: whenMs != null ? formatWarsawWhen(whenMs, locale) : "—",
    });
  }

  const auto = card?.hasRun === true && card.runOrigin === ORIGIN_AUTO;
  if (auto && card.runStatus === RUN_STATUS_PARTIAL) {
    const done = doneCount(card.legsDone);
    empty.partialHeadline = translate(locale, "mainnet.autoPartial", { done });
    empty.vaultNote = translate(locale, "mainnet.autoVaultLeft");
    empty.manualNote = translate(locale, "mainnet.manualFresh");
    if (lastPass) {
      for (let index = 0; index < 3; index++) {
        if ((card.legsDone & (1 << index)) !== 0) continue;
        const mint = card.runMints[index];
        if (!mint) continue;
        const leg = lastPass.legs.find((row) => row.mint === mint && row.status === "skipped");
        if (!leg) continue;
        empty.skipped.push(
          translate(locale, "mainnet.autoSkipped", {
            token: tokenName(mint, locale),
            reason: skipReasonText(leg.reason, locale),
          }),
        );
      }
    }
  }

  if (auto && card) {
    for (let index = 0; index < 3; index++) {
      const mint = card.runMints[index];
      if (!mint) continue;
      const amount = formatRentUsdc(rentMicro(card, lastPass, index, mint), locale);
      if (!amount) continue;
      empty.rentLines.push(
        translate(locale, "mainnet.rentLine", {
          token: tokenName(mint, locale),
          amount,
        }),
      );
    }
  }

  return empty;
}
