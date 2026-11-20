/**
 * Mirror of the on-chain beta limits. The program is the enforcer.
 * These numbers exist so the UI can match it. They are checked against
 * scripts/fixtures/beta-limits.json, copied from the program branch.
 * No other file should spell the interval literals.
 */

import { PublicKey } from "@solana/web3.js";
import { formatFeeAmount } from "@/lib/fee-display";
import { formatGrouped } from "@/lib/number-format";
import { PREDCA_MAINNET_PROGRAM } from "@/lib/owner-buy";

export const BETA_MIN_INTERVAL_S = 3600;
export const BETA_MAX_USDC_PER_TOKEN = 1_000_000;
export const FULL_MIN_INTERVAL_S = 604800;
export const BETA_WEEKLY_BUDGET_MAX_RAW = 3 * BETA_MAX_USDC_PER_TOKEN;

/** Account length after the 8-byte discriminator. `beta` is the last byte. */
export const PROGRAM_CONFIG_LEN = 77;
export const BETA_ACCOUNT_OFFSET = 76;

/** ProgramConfig discriminator from idl/predca-mainnet.json. */
export const PROGRAM_CONFIG_DISC = Uint8Array.from([
  196, 210, 90, 231, 144, 149, 140, 63,
]);

const USDC_UNIT = 1_000_000;
const LAMPORTS_PER_SOL = 1_000_000_000;
const BETA_CACHE_MS = 60_000;

export type BetaFlag = boolean | null;

export type BetaConnection = {
  getAccountInfo(
    pubkey: PublicKey,
  ): Promise<{ data: Uint8Array } | null>;
};

let betaCache: { at: number; value: BetaFlag } | null = null;
let published: BetaFlag = null;
const betaListeners = new Set<() => void>();

function publishBeta(value: BetaFlag): void {
  published = value;
  for (const listener of betaListeners) listener();
}

export function subscribeBeta(listener: () => void): () => void {
  betaListeners.add(listener);
  return () => {
    betaListeners.delete(listener);
  };
}

export function betaSnapshot(): BetaFlag {
  return published;
}

export function resetBetaCache(): void {
  betaCache = null;
  published = null;
}

export function configPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    new PublicKey(PREDCA_MAINNET_PROGRAM),
  )[0];
}

/**
 * Byte 76 of a ProgramConfig account. Short, closed, or foreign data is unknown.
 * Unknown is not `false`.
 */
export function decodeBeta(data: Uint8Array | null | undefined): BetaFlag {
  if (!data || data.length < PROGRAM_CONFIG_LEN) return null;
  for (let i = 0; i < PROGRAM_CONFIG_DISC.length; i++) {
    if (data[i] !== PROGRAM_CONFIG_DISC[i]) return null;
  }
  const flag = data[BETA_ACCOUNT_OFFSET];
  if (flag === 1) return true;
  if (flag === 0) return false;
  return null;
}

/**
 * Live `beta` from the config PDA. A missing account, a short account, or an
 * RPC error is `null` (unknown). The short cache is bypassed with `fresh`.
 */
export async function readBeta(
  connection: BetaConnection,
  opts?: { fresh?: boolean; now?: number },
): Promise<BetaFlag> {
  const now = opts?.now ?? Date.now();
  if (!opts?.fresh && betaCache && now - betaCache.at < BETA_CACHE_MS && now >= betaCache.at) {
    return betaCache.value;
  }
  try {
    const info = await connection.getAccountInfo(configPda());
    const value = info == null ? null : decodeBeta(info.data);
    betaCache = { at: now, value };
    publishBeta(value);
    return value;
  } catch {
    betaCache = { at: now, value: null };
    publishBeta(null);
    return null;
  }
}

/** Fail-closed for the automaton. A manual buy is never in this set. */
export function autoLimitsActive(beta: BetaFlag): boolean {
  return beta !== false;
}

/** Manual purchases have no interval and no amount cap in either mode. */
export function manualBuyRestricted(beta: BetaFlag): boolean {
  void beta;
  return false;
}

export function betaWeeklyBudgetMaxUsd(): number {
  return BETA_WEEKLY_BUDGET_MAX_RAW / USDC_UNIT;
}

export function betaPerTokenUsd(): number {
  return BETA_MAX_USDC_PER_TOKEN / USDC_UNIT;
}

export function betaIntervalHours(): number {
  return BETA_MIN_INTERVAL_S / 60 / 60;
}

export function fullIntervalDays(): number {
  return FULL_MIN_INTERVAL_S / 60 / 60 / 24;
}

export function betaMaxUsdLabel(): string {
  const usd = betaWeeklyBudgetMaxUsd();
  return Number.isInteger(usd) ? String(usd) : formatGrouped(usd, { max: 2 });
}

export function betaPerTokenUsdLabel(): string {
  const usd = betaPerTokenUsd();
  return Number.isInteger(usd) ? String(usd) : formatGrouped(usd, { max: 2 });
}

export function autoIntervalMs(beta: BetaFlag): number {
  const seconds = beta === false ? FULL_MIN_INTERVAL_S : BETA_MIN_INTERVAL_S;
  return seconds * 1000;
}

/**
 * Next automatic buy. Anchor is `lastRunTs` only. `null` beta uses the beta
 * interval (fail-closed for the automaton). No run-open timestamp.
 */
export function nextAutoBuyAtMs(lastRunTsMs: number | null, beta: BetaFlag): number | null {
  if (lastRunTsMs == null || !Number.isFinite(lastRunTsMs) || lastRunTsMs <= 0) return null;
  return lastRunTsMs + autoIntervalMs(beta);
}

export function clampAutoBudgetUsd(
  usd: number,
  beta: BetaFlag,
  autoEnabled: boolean,
): { usd: number; clamped: boolean } {
  if (!autoLimitsActive(beta) || !autoEnabled) return { usd, clamped: false };
  if (!Number.isFinite(usd)) return { usd, clamped: false };
  const max = betaWeeklyBudgetMaxUsd();
  if (usd > max + 1e-9) return { usd: max, clamped: true };
  return { usd, clamped: false };
}

export type BudgetSaveGate =
  | { ok: true; amountUsd: number }
  | { ok: false; reason: "over_beta" };

/** Refuse a budget transaction above the cap while the automaton is on. Do not rewrite the amount. */
export function gateSaveBudget(
  amountUsd: number,
  beta: BetaFlag,
  autoEnabled: boolean,
): BudgetSaveGate {
  if (!autoLimitsActive(beta) || !autoEnabled) return { ok: true, amountUsd };
  if (amountUsd > betaWeeklyBudgetMaxUsd() + 1e-9) return { ok: false, reason: "over_beta" };
  return { ok: true, amountUsd };
}

export type EnableAutoGate =
  | { action: "enable"; amountUsd: number }
  | { action: "ask" };

/**
 * Enabling above the cap asks the user. Nothing is written and nothing is sent
 * until they pick a button.
 */
export function gateEnableAuto(amountUsd: number, beta: BetaFlag): EnableAutoGate {
  if (!autoLimitsActive(beta)) return { action: "enable", amountUsd };
  if (amountUsd > betaWeeklyBudgetMaxUsd() + 1e-9) return { action: "ask" };
  return { action: "enable", amountUsd };
}

export function autoBudgetOverCap(
  amountUsd: number,
  beta: BetaFlag,
  autoEnabled: boolean,
): boolean {
  return autoLimitsActive(beta) && autoEnabled && amountUsd > betaWeeklyBudgetMaxUsd() + 1e-9;
}

/** Total USDC base units for a manual run, floored to 6 decimals. */
export function manualTotalRaw(totalUsd: number): bigint {
  if (!Number.isFinite(totalUsd) || totalUsd <= 0) return BigInt(0);
  const scaled = Math.floor(totalUsd * USDC_UNIT + 1e-9);
  if (!Number.isSafeInteger(scaled) || scaled <= 0) return BigInt(0);
  return BigInt(scaled);
}

/** Per-stock amount. The same integer goes to every `owner_buy_leg`. */
export function manualLegRaw(totalUsd: number): bigint {
  return manualTotalRaw(totalUsd) / BigInt(3);
}

export function manualLegUsd(totalUsd: number): number {
  return Number(manualLegRaw(totalUsd)) / USDC_UNIT;
}

/**
 * Manual run total typed by the user. Above zero. No weekly minimum.
 * Comma or dot is the decimal mark. The chain amount is floored later.
 */
export function parseManualTotalUsd(text: string): number | null {
  const compact = text.trim().replace(/[\s\u00a0]/g, "");
  if (!compact) return null;
  if (compact.includes(".") && compact.includes(",")) return null;
  const normalized = compact.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

export type ManualBuyBlock = "ok" | "zero" | "vault";

export function manualBuyBlock(
  totalUsd: number,
  vaultUsd: number | null,
): ManualBuyBlock {
  if (manualLegRaw(totalUsd) <= BigInt(0)) return "zero";
  if (vaultUsd == null || !Number.isFinite(vaultUsd) || vaultUsd < totalUsd) return "vault";
  return "ok";
}

export type BetaCopyLocale = "pl" | "en";

/**
 * Hidden only when the chain says beta is off. Unknown stays visible and says
 * the mode is still being checked.
 */
export function betaBannerText(locale: BetaCopyLocale, beta: BetaFlag): string | null {
  if (beta === false) return null;
  const hours = betaIntervalHours();
  const per = betaPerTokenUsdLabel();
  const base =
    locale === "en"
      ? `Beta: automatic purchases every ${hours} h, max ${per} USD per stock; manual purchases have no limit`
      : `Beta: automatyczne zakupy co ${hours} h, maks. ${per} USD na akcję; ręczne zakupy bez limitu`;
  if (beta === true) return base;
  const note =
    locale === "en"
      ? " Mode status is being checked. The program is the enforcer."
      : " Status trybu jest sprawdzany. Rzeczywistym egzekutorem jest program.";
  return base + note;
}

export function tokenAtaRentUsd(lamports: number | null, solUsd: number | null): number | null {
  if (lamports == null || solUsd == null) return null;
  if (!Number.isFinite(lamports) || lamports <= 0) return null;
  if (!Number.isFinite(solUsd) || solUsd <= 0) return null;
  const usd = (lamports / LAMPORTS_PER_SOL) * solUsd;
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return usd;
}

/**
 * Cost line under the banner. Rent and the SOL price are arguments from a
 * live RPC read and a live Jupiter read. Missing either one drops the numbers.
 * The fee figure, when present, comes from formatFeeAmount.
 */
export function betaCostText(args: {
  locale: BetaCopyLocale;
  rentLamports: number | null;
  solUsd: number | null;
  feeUsd: number | null;
}): string {
  const locale = args.locale;
  const rentUsd = tokenAtaRentUsd(args.rentLamports, args.solUsd);
  if (rentUsd == null) {
    return locale === "en"
      ? "The purchase fee on a small buy is negligible. Creating the token account (once, on the first purchase of that stock) is a noticeable part of the buy."
      : "Opłata za zakup przy małej kwocie jest znikoma. Założenie konta tokena (jednorazowo, przy pierwszym zakupie tej akcji) stanowi zauważalną część zakupu.";
  }
  const per = betaPerTokenUsdLabel();
  const perUsd = betaPerTokenUsd();
  const pct = formatGrouped((rentUsd / perUsd) * 100, { max: 1 });
  const rentLabel = formatGrouped(rentUsd, { max: 4 });
  const feeLabel = typeof args.feeUsd === "number" ? formatFeeAmount(args.feeUsd) : null;
  const feeBit = feeLabel
    ? locale === "en"
      ? ` (about ${feeLabel} USD)`
      : ` (ok. ${feeLabel} USD)`
    : locale === "en"
      ? " (a fraction of a cent)"
      : " (ułamek centa)";
  if (locale === "en") {
    return `On a purchase of about ${per} USD the purchase fee is negligible${feeBit}. ≈ ${rentLabel} USD to create the token account (once, on the first purchase of that stock), about ${pct}% of a ${per} USD purchase.`;
  }
  return `Przy zakupie za ok. ${per} USD opłata za zakup jest znikoma${feeBit}. ≈ ${rentLabel} USD za założenie konta tokena (jednorazowo, przy pierwszym zakupie tej akcji), czyli ≈ ${pct}% zakupu ${per} USD.`;
}
