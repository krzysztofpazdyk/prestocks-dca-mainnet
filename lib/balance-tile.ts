/**
 * Vault and wallet USDC tiles.
 * A settled read shows $0 when the balance is 0 or the account is missing.
 * A dash stays before connect, while loading, and when the read failed.
 */

export function settledBalanceText(
  value: number | null,
  settled: boolean,
  format: (amount: number) => string,
): string {
  if (settled) {
    const amount = value != null && Number.isFinite(value) ? value : 0;
    return format(amount);
  }
  if (value != null && Number.isFinite(value)) return format(value);
  return "—";
}
