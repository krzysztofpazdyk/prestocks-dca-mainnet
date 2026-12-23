/**
 * Wallet-picker open/close decisions. These match the old effects:
 * a new error opens the list, and a settled connection closes it.
 * The caller remembers the previous snapshot so a manual open is left
 * alone until the connection state actually changes.
 */

export function pickerShouldOpenForError(
  error: string | null,
  seenError: string | null,
): boolean {
  return Boolean(error) && seenError !== error;
}

export type SettleSnapshot = {
  busy: boolean;
  dropped: boolean;
  staleHold: boolean;
  connected: boolean;
  hasPublicKey: boolean;
  pinnedAddress: string | null;
  error: string | null;
  /** Same identity comparison as the effect dependency on job.publicKey. */
  publicKey: unknown;
};

export function settleDepsChanged(
  prev: SettleSnapshot | null,
  next: SettleSnapshot,
): boolean {
  if (prev == null) return true;
  return (
    prev.busy !== next.busy ||
    prev.dropped !== next.dropped ||
    prev.staleHold !== next.staleHold ||
    prev.connected !== next.connected ||
    prev.hasPublicKey !== next.hasPublicKey ||
    prev.pinnedAddress !== next.pinnedAddress ||
    prev.error !== next.error ||
    prev.publicKey !== next.publicKey
  );
}

export function connectionSettled(next: SettleSnapshot): boolean {
  return (
    !next.dropped &&
    !next.staleHold &&
    ((next.connected && next.hasPublicKey) || Boolean(next.pinnedAddress))
  );
}

export function pickerShouldClose(
  next: SettleSnapshot,
  depsChanged: boolean,
): boolean {
  return depsChanged && !next.busy && connectionSettled(next) && !next.error;
}

/** Rows the picker already draws itself. Extra standard wallets must not repeat them. */
export const PICKER_RESERVED_NAMES = ["Phantom", "Solflare", "Privy"] as const;

/**
 * `WalletReadyState.Installed`. Loadable and NotDetected stay off the extra list.
 * The enum value is this string; the helper does not import the adapter package.
 */
export const WALLET_STANDARD_INSTALLED = "Installed";

export type PickerWallet = {
  adapter: { name: string; icon?: string };
  readyState: string;
};

const PHANTOM_NAME = "Phantom";
const SOLFLARE_NAME = "Solflare";

/**
 * Installed Wallet Standard wallets (Phantom, Solflare, Jupiter Mobile, …)
 * come before a Phantom or Solflare row that is not installed.
 * Privy stays out of this list; the picker renders it last.
 */
export function pickerNameOrder(wallets: readonly PickerWallet[]): string[] {
  const phantom = wallets.find((wallet) => wallet.adapter.name === PHANTOM_NAME);
  const solflare = wallets.find((wallet) => wallet.adapter.name === SOLFLARE_NAME);
  const phantomOn = phantom?.readyState === WALLET_STANDARD_INSTALLED;
  const solflareOn = solflare?.readyState === WALLET_STANDARD_INSTALLED;
  const names: string[] = [];
  if (phantomOn) names.push(PHANTOM_NAME);
  if (solflareOn) names.push(SOLFLARE_NAME);
  for (const extra of extraInstalledWallets(wallets)) names.push(extra.adapter.name);
  if (!phantomOn) names.push(PHANTOM_NAME);
  if (!solflareOn) names.push(SOLFLARE_NAME);
  return names;
}

/**
 * Installed Wallet Standard wallets other than Phantom, Solflare, and Privy.
 * The first row wins when the same name is listed twice.
 */
export function extraInstalledWallets<T extends PickerWallet>(
  wallets: readonly T[],
  reserved: readonly string[] = PICKER_RESERVED_NAMES,
): T[] {
  const seen = new Set<string>(reserved);
  const extras: T[] = [];
  for (const wallet of wallets) {
    const name = wallet.adapter.name;
    if (!name || seen.has(name)) continue;
    if (wallet.readyState !== WALLET_STANDARD_INSTALLED) continue;
    seen.add(name);
    extras.push(wallet);
  }
  return extras;
}
