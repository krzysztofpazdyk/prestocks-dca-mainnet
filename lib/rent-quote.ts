/**
 * Rent from getMinimumBalanceForRentExemption.
 * Sizes are account lengths. Lamports come from RPC, never from a constant.
 */

export const USER_CONFIG_SPACE = 314;
export const VAULT_USDC_SPACE = 165;
export const TOKEN_2022_ATA_SPACE = 191;
export const SPL_ATA_SPACE = 165;
/** PriceRef account length. Rent is the program's 89-byte exemption. */
export const PRICE_REF_DATA_LEN = 89;
export const PRICE_REF_RENT_LAMPORTS = 1_102_360;

/** Lamports to add when the price-reference account does not exist yet. */
export function priceRefQuoteLamports(accountExists: boolean): number {
  return accountExists ? 0 : PRICE_REF_RENT_LAMPORTS;
}

export type RentConnection = {
  getMinimumBalanceForRentExemption(space: number): Promise<number>;
};

export type OnboardingRent = {
  userConfigLamports: number;
  vaultLamports: number;
  tokenAtaLamports: number;
  usdcAtaLamports: number;
};

export async function onboardingRent(connection: RentConnection): Promise<OnboardingRent> {
  const [userConfigLamports, vaultLamports, tokenAtaLamports, usdcAtaLamports] =
    await Promise.all([
      connection.getMinimumBalanceForRentExemption(USER_CONFIG_SPACE),
      connection.getMinimumBalanceForRentExemption(VAULT_USDC_SPACE),
      connection.getMinimumBalanceForRentExemption(TOKEN_2022_ATA_SPACE),
      connection.getMinimumBalanceForRentExemption(SPL_ATA_SPACE),
    ]);
  return { userConfigLamports, vaultLamports, tokenAtaLamports, usdcAtaLamports };
}

/** Token-2022 ATA rent. The lamports come from RPC, not from a fixed number. */
export function tokenAtaRentLamports(connection: RentConnection): Promise<number> {
  return connection.getMinimumBalanceForRentExemption(TOKEN_2022_ATA_SPACE);
}

export function lamportsToSol(lamports: number): number {
  return lamports / 1_000_000_000;
}
