/**
 * Visible PreStocks disclosures. Same sentences as lib/i18n.tsx.
 * Not a footnote. Stored risk flag is only "1" — never a price.
 */

export const FEE_DISCLOSURE_PL =
  "Tokeny PreStocks pobierają 1% opłaty przy każdym transferze, także przy zakupie (już uwzględnione w liczbie tokenów) i przy późniejszej sprzedaży lub przelewie.";

export const FEE_DISCLOSURE_EN =
  "PreStocks tokens charge a 1% fee on every transfer, including the purchase (already included in the token amount) and any later sale or transfer.";

export const RISK_DISCLOSURE_PL =
  "Emitent PreStocks może wstrzymać transfery tokenów (pause) oraz ma stałego delegata (permanent delegate), który może przenieść lub spalić tokeny z każdego konta. Opłatę transferową emitent może zmienić.";

export const RISK_DISCLOSURE_EN =
  "The PreStocks issuer can pause token transfers and has a permanent delegate that can move or burn tokens from any account. The issuer can change the transfer fee.";

export const PRESTOCKS_URL = "https://prestocks.com";

export const AUTO_RUN_BLOCK_PL = "Trwa zakup automatyczny. Spróbuj później.";
export const AUTO_RUN_BLOCK_EN = "An automatic purchase is in progress. Try again later.";

export const SLIPPAGE_PL =
  "Cena zmieniła się bardziej niż dopuszczalne — spróbuj ponownie";
export const SLIPPAGE_EN = "The price moved more than allowed — try again";

export const PAUSED_PL = "Zakupy są chwilowo wstrzymane";
export const PAUSED_EN = "Purchases are paused for now";

export const PRICE_UNAVAILABLE_PL = "Cena niedostępna";
export const PRICE_UNAVAILABLE_EN = "Price unavailable";

export const PARTIAL_RUN_PL = "Zakup częściowy";
export const PARTIAL_RUN_EN = "Partial purchase";

export const RENT_TITLE_PL = "Koszt założenia konta (zwrotny)";
export const RENT_TITLE_EN = "Account setup cost (refundable)";

export const RENT_NOTE_PL = "wraca w całości przy zamknięciu konta";
export const RENT_NOTE_EN = "comes back in full when the account is closed";

export const CLOSE_BLOCKED_PL =
  "Konto tokena ma saldo — zamknięcie jest niedostępne, aż saldo spadnie do zera.";
export const CLOSE_BLOCKED_EN =
  "The token account has a balance — closing stays unavailable until the balance is zero.";

export function feeDisclosure(locale: "pl" | "en"): string {
  return locale === "en" ? FEE_DISCLOSURE_EN : FEE_DISCLOSURE_PL;
}

export function riskDisclosure(locale: "pl" | "en"): string {
  return locale === "en" ? RISK_DISCLOSURE_EN : RISK_DISCLOSURE_PL;
}
