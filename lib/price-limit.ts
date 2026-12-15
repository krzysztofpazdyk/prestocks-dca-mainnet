/**
 * User-facing price-limit alert. Numbers are the keeper's E9 fields / 1e9.
 * No local limit math and no stored prices.
 */

export type PriceLimitEntry = {
  attemptPriceE9: string;
  refPriceE9: string;
  ts: number;
};

export type PriceLimitAlert = {
  lead: string;
  rest: string;
  text: string;
  pct: string;
  attemptUsd: string;
  refUsd: string;
  when: string;
};

function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return n.toFixed(6).replace(/\.?0+$/, "");
}

function formatPct(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  if (!Number.isFinite(rounded)) return "—";
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function warsawTime(unixSec: number, locale: "pl" | "en"): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "pl-PL", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(unixSec * 1000));
}

/** Null when the keeper has cleared the mint. */
export function priceLimitAlert(args: {
  token: string;
  entry: PriceLimitEntry | null | undefined;
  locale: "pl" | "en";
}): PriceLimitAlert | null {
  const entry = args.entry;
  if (!entry) return null;
  if (!/^\d+$/.test(entry.attemptPriceE9) || !/^\d+$/.test(entry.refPriceE9)) return null;
  const attempt = Number(entry.attemptPriceE9) / 1e9;
  const ref = Number(entry.refPriceE9) / 1e9;
  if (!(attempt > 0) || !(ref > 0) || !Number.isInteger(entry.ts)) return null;
  const pct = formatPct((attempt / ref - 1) * 100);
  const attemptUsd = formatUsd(attempt);
  const refUsd = formatUsd(ref);
  const when = warsawTime(entry.ts, args.locale);
  if (args.locale === "en") {
    const lead = `${args.token} purchase paused by the price limit.`;
    const rest =
      `The attempted price ${attemptUsd} USD is ${pct}% above the previous buy (${refUsd} USD; limit +55%, growing by another 55% for each full day without a buy). ` +
      `Auto-buy will try again next cycle. A manual buy of this token has no limit and sets a new reference price. ${when}`;
    return { lead, rest, text: `${lead} ${rest}`, pct, attemptUsd, refUsd, when };
  }
  const lead = `Zakup ${args.token} wstrzymany przez limit ceny.`;
  const rest =
    `Cena próby ${attemptUsd} USD jest o ${pct}% wyższa niż przy poprzednim zakupie (${refUsd} USD; limit +55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu). ` +
    `Automat spróbuje w kolejnym cyklu. Zakup ręczny tego tokenu nie ma limitu i ustawia nową cenę odniesienia. ${when}`;
  return { lead, rest, text: `${lead} ${rest}`, pct, attemptUsd, refUsd, when };
}
