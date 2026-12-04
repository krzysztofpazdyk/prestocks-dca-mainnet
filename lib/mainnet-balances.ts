/**
 * Raw Token-2022 balance. Amount is the u64 at offset 64.
 * uiAmount is not used. Extra extension bytes are ignored.
 */

import { PublicKey, type Connection } from "@solana/web3.js";
import { ataFor } from "@/lib/ata";
import { walletTokens } from "@/lib/token-registry";
import { PRESTOCK_DECIMALS } from "@/lib/universe";
import { isRateOrNetworkError, type TokenBalanceRead } from "@/lib/predca";

const AMOUNT_OFFSET = 64;

/** Null when the account is too short to hold a token amount. */
export function rawAmountAt64(data: Uint8Array): bigint | null {
  if (data.byteLength < AMOUNT_OFFSET + 8) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(AMOUNT_OFFSET, true);
}

/**
 * Owner PreStocks ATAs on mainnet (Token-2022).
 * `amount` is raw / 10^decimals with multiplier 1. The UI multiplies by the live Jupiter multiplier.
 */
export async function fetchMainnetPrestocksBalances(
  connection: Connection,
  owner: PublicKey,
): Promise<TokenBalanceRead> {
  const entries = walletTokens().map((token) => ({
    name: token.name,
    mint: new PublicKey(token.mint),
  }));
  const atas = entries.map((row) => ({
    ...row,
    ata: ataFor(owner, row.mint),
  }));
  try {
    const infos = await connection.getMultipleAccountsInfo(atas.map((row) => row.ata));
    if (infos.length !== atas.length) {
      return { balances: [], status: "unknown", detail: "balances.warning" };
    }
    const rows = [];
    for (let i = 0; i < atas.length; i++) {
      const info = infos[i];
      const { name, mint } = atas[i];
      if (!info) {
        rows.push({ name, mint, amount: 0, raw: BigInt(0) });
        continue;
      }
      const raw = rawAmountAt64(Uint8Array.from(info.data));
      if (raw == null) {
        return { balances: [], status: "unknown", detail: "balances.warning" };
      }
      const amount = Number(raw) / 10 ** PRESTOCK_DECIMALS;
      rows.push({
        name,
        mint,
        amount: Number.isFinite(amount) ? amount : 0,
        raw,
      });
    }
    rows.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    return { balances: rows, status: "ok", detail: null };
  } catch (e) {
    if (isRateOrNetworkError(e)) {
      return { balances: [], status: "unknown", detail: "balances.warning" };
    }
    const detail = e instanceof Error ? e.message : String(e);
    return { balances: [], status: "error", detail };
  }
}
