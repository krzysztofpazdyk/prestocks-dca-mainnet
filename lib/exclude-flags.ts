/**
 * On-chain `exclude_flags` bits, same order as `lib/mainnet-mints.mjs`
 * and the program allowlist. Bit 0 is the low bit.
 *
 * 0 SpaceX, 1 Anthropic, 2 Anduril, 3 OpenAI,
 * 4 Neuralink, 5 FigureAI, 6 Kalshi, 7 Polymarket.
 *
 * A mint is excluded when its bit is set or the user prefs name it.
 * Prices are not stored here.
 */

import { MINTS, nameForMint } from "@/lib/universe";

export const EXCLUDE_FLAG_MINTS: readonly string[] = [
  MINTS.SpaceX,
  MINTS.Anthropic,
  MINTS.Anduril,
  MINTS.OpenAI,
  MINTS.Neuralink,
  MINTS.FigureAI,
  MINTS.Kalshi,
  MINTS.Polymarket,
];

export function normTokenName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

export function excludeBitIndex(mint: string): number {
  return EXCLUDE_FLAG_MINTS.indexOf(mint);
}

export function mintExcludedByFlags(mint: string, flags: number): boolean {
  const index = excludeBitIndex(mint);
  if (index < 0) return false;
  return (flags & (1 << index)) !== 0;
}

export function mintExcludedByPrefs(mint: string, prefNames: readonly string[]): boolean {
  const name = nameForMint(mint);
  if (!name) return false;
  const want = normTokenName(name);
  return prefNames.some((pref) => normTokenName(pref) === want);
}

/** On-chain bit or a user preference. Either one excludes the mint. */
export function mintExcluded(
  mint: string,
  flags: number,
  prefNames: readonly string[],
): boolean {
  return mintExcludedByFlags(mint, flags) || mintExcludedByPrefs(mint, prefNames);
}

/**
 * First three ranked names that are still allowed.
 * An excluded name is skipped, so the next name can fill the trio.
 */
export function proposeMainnetTrio(
  rankedNames: readonly string[],
  flags: number,
  prefNames: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of rankedNames) {
    const mint = MINTS[name];
    if (!mint || seen.has(mint)) continue;
    if (mintExcluded(mint, flags, prefNames)) continue;
    seen.add(mint);
    out.push(name);
    if (out.length === 3) break;
  }
  return out;
}
