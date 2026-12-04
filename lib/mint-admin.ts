/**
 * Admin panel visibility. Hiding the panel is not access control.
 * The program rejects a signer that is not config.authority.
 */

import { PublicKey } from "@solana/web3.js";
import { PROGRAM_CONFIG_DISC } from "@/lib/beta-limits";

export function configAuthority(data: Uint8Array | null | undefined): string | null {
  if (!data || data.length < 40) return null;
  for (let i = 0; i < PROGRAM_CONFIG_DISC.length; i++) {
    if (data[i] !== PROGRAM_CONFIG_DISC[i]) return null;
  }
  try {
    return new PublicKey(data.subarray(8, 40)).toBase58();
  } catch {
    return null;
  }
}

export function showAdminPanel(
  wallet: string | null | undefined,
  authority: string | null | undefined,
): boolean {
  if (!wallet || !authority) return false;
  return wallet === authority;
}
