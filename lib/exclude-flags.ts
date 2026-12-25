/**
 * On-chain exclusions are a 16-byte bitmap. Bit i is MintList.entries[i].
 * User prefs still exclude by name. The obsolete u8 flag is not read.
 */

import { bitmapWithBit, emptyExcludeBitmap } from "@/lib/mainnet-ix";
import { isActiveMint, mintForName, nameForMint, walletTokens } from "@/lib/token-registry";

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
 * Rows for the names `proposeMainnetTrio` keeps, in that order.
 * On-chain bits, local exclusions, and retired mints are skipped.
 * Later ranked rows fill a slot the trio dropped.
 */
export function displayedTop3<T extends { name: string }>(
  ranked: readonly T[],
  bitmap: Uint8Array,
  prefNames: readonly string[],
): T[] {
  const names = proposeMainnetTrio(
    ranked.map((row) => row.name),
    bitmap,
    prefNames,
  );
  const byNorm = new Map<string, T>();
  for (const row of ranked) {
    const key = normTokenName(row.name);
    if (!byNorm.has(key)) byNorm.set(key, row);
  }
  const out: T[] = [];
  for (const name of names) {
    const row = byNorm.get(normTokenName(name));
    if (row) out.push(row);
  }
  return out;
}
