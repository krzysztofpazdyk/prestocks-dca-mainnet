/**
 * On-chain exclusions are a 16-byte bitmap. Bit i is MintList.entries[i].
 * User prefs still exclude by name. The obsolete u8 flag is not read.
 */

import { isProductExcluded } from "@/lib/exclusions";
import { bitmapWithBit, emptyExcludeBitmap } from "@/lib/mainnet-ix";
import {
  canonicalToken,
  isActiveMint,
  mintForName,
  nameForMint,
  tokenByCanonical,
  walletTokens,
} from "@/lib/token-registry";

export { bitmapWithBit, emptyExcludeBitmap };

export function normTokenName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

export function excludeBit(bitmap: Uint8Array, index: number): boolean {
  if (index < 0 || index >= 128 || bitmap.length < 16) return false;
  return (bitmap[index >> 3] & (1 << (index & 7))) !== 0;
}

function indexOfMint(mint: string): number {
  const found = walletTokens().find((token) => token.mint === mint);
  return found ? found.index : -1;
}

export function mintExcludedByBitmap(mint: string, bitmap: Uint8Array): boolean {
  const index = indexOfMint(mint);
  if (index < 0) return false;
  return excludeBit(bitmap, index);
}

export function mintExcludedByPrefs(mint: string, prefNames: readonly string[]): boolean {
  const name = nameForMint(mint);
  if (!name) return false;
  const want = normTokenName(name);
  return prefNames.some((pref) => normTokenName(pref) === want);
}

/** Bitmap bit or a user preference. Either one excludes the mint. */
export function mintExcluded(
  mint: string,
  bitmap: Uint8Array,
  prefNames: readonly string[],
): boolean {
  return mintExcludedByBitmap(mint, bitmap) || mintExcludedByPrefs(mint, prefNames);
}

/**
 * First three ranked names that are still active and allowed.
 * An excluded or retired name is skipped.
 */
export function proposeMainnetTrio(
  rankedNames: readonly string[],
  bitmap: Uint8Array,
  prefNames: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of rankedNames) {
    const mint = mintForName(name);
    if (!mint || !isActiveMint(mint) || seen.has(mint)) continue;
    if (mintExcluded(mint, bitmap, prefNames)) continue;
    seen.add(mint);
    out.push(nameForMint(mint) ?? name);
    if (out.length === 3) break;
  }
  return out;
}

/**
 * Recommendation-only alias check. Purchase authorization still uses
 * `mintExcluded`, which compares names with whitespace removed.
 * Ranking also drops punctuation variants (`Space-X` / `SpaceX`) and a mint
 * resolved from an exclusion name.
 */
function recommendationExcluded(
  row: { name: string; mint?: string | null },
  prefNames: readonly string[],
): boolean {
  const prefs = [...prefNames];
  if (isProductExcluded(row, prefs)) return true;
  const resolved = tokenByCanonical(row.name);
  if (resolved) {
    if (isProductExcluded({ name: resolved.name, mint: resolved.mint }, prefs)) return true;
    if (prefNames.some((pref) => canonicalToken(pref) === canonicalToken(resolved.name))) {
      return true;
    }
  }
  if (prefNames.some((pref) => canonicalToken(pref) === canonicalToken(row.name))) return true;
  const rowMint = (row.mint && row.mint.trim()) || mintForName(row.name);
  if (!rowMint) return false;
  for (const pref of prefNames) {
    const excludedMint = mintForName(pref);
    if (excludedMint && excludedMint === rowMint) return true;
  }
  return false;
}

/**
 * Rows for the names `proposeMainnetTrio` keeps, in that order.
 * On-chain bits, local exclusions, punctuation aliases, and retired mints are skipped.
 * Later ranked rows fill a slot the trio dropped.
 * `proposeMainnetTrio` itself is unchanged.
 */
export function displayedTop3<T extends { name: string; mint?: string | null }>(
  ranked: readonly T[],
  bitmap: Uint8Array,
  prefNames: readonly string[],
): T[] {
  const allowed = ranked.filter((row) => !recommendationExcluded(row, prefNames));
  const names = proposeMainnetTrio(
    allowed.map((row) => row.name),
    bitmap,
    prefNames,
  );
  const byCanon = new Map<string, T>();
  for (const row of allowed) {
    const key = canonicalToken(row.name);
    if (!byCanon.has(key)) byCanon.set(key, row);
  }
  const out: T[] = [];
  for (const name of names) {
    const row = byCanon.get(canonicalToken(name));
    if (!row || recommendationExcluded(row, prefNames)) continue;
    out.push(row);
  }
  return out;
}
