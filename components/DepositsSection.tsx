"use client";

import { useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { isMainnetCluster } from "@/lib/cluster";
import { useI18n } from "@/lib/i18n";
import { usePredca } from "@/lib/hooks/usePredca";
import { useTokenRegistry } from "@/lib/hooks/useTokenRegistry";
import {
  base58Encode,
  batchesOf,
  closePriceRefInstruction,
  decodePriceRef,
  depositStatuses,
  isRecoverablePriceRef,
  PRICE_REF_DISC,
  type DepositStatus,
} from "@/lib/price-ref";
import { programId } from "@/lib/predca";
import { lamportsToSol } from "@/lib/rent-quote";
import { nameForMint } from "@/lib/token-registry";
import { warsawTime } from "@/lib/price-limit";

const EMPTY_BITMAP = new Uint8Array(16);

type Row = {
  pubkey: PublicKey;
  mint: string;
  lamports: number;
  lastBuyTs: bigint;
  statuses: DepositStatus[];
  recoverable: boolean;
};

export function DepositsSection() {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const predca = usePredca();
  const registry = useTokenRegistry();
  const [rows, setRows] = useState<Row[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [reload, setReload] = useState(0);
  const lang = locale === "en" ? "en" : "pl";
  const ownerKey = publicKey?.toBase58() ?? "";
  const [seenOwner, setSeenOwner] = useState(ownerKey);
  if (seenOwner !== ownerKey) {
    setSeenOwner(ownerKey);
    setRows([]);
  }
  const bitmap = predca.config?.excludeBitmap ?? EMPTY_BITMAP;

  useEffect(() => {
    const owner = publicKey;
    if (!owner || !isMainnetCluster()) return;
    let cancelled = false;
    void (async () => {
      try {
        const found = await connection.getProgramAccounts(programId(), {
          filters: [
            { memcmp: { offset: 0, bytes: base58Encode(PRICE_REF_DISC) } },
            { memcmp: { offset: 8, bytes: owner.toBase58() } },
          ],
        });
        if (cancelled) return;
        const list = registry.tokens.map((token) => ({
          mint: token.mint,
          active: token.active,
          index: token.index,
        }));
        const nowSec = Math.floor(Date.now() / 1000);
        const next: Row[] = [];
        for (const row of found) {
          const decoded = decodePriceRef(Uint8Array.from(row.account.data));
          if (!decoded || !decoded.owner.equals(owner)) continue;
          const mint = decoded.mint.toBase58();
          next.push({
            pubkey: row.pubkey,
            mint,
            lamports: row.account.lamports,
            lastBuyTs: decoded.lastBuyTs,
            statuses: depositStatuses(mint, decoded.lastBuyTs, list, bitmap, nowSec),
            recoverable: isRecoverablePriceRef(mint, decoded.lastBuyTs, list, bitmap, nowSec),
          });
        }
        if (!cancelled) setRows(next);
      } catch {
        if (!cancelled) setRows([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, publicKey, bitmap, registry.tokens, reload]);

  if (!isMainnetCluster() || !publicKey) return null;

  const recoverable = rows.filter((row) => row.recoverable);
  const sum = rows.reduce((total, row) => total + row.lamports, 0);
  const recoverSum = recoverable.reduce((total, row) => total + row.lamports, 0);

  async function recover() {
    if (!publicKey || recoverable.length === 0) return;
    const pid = programId();
    for (const batch of batchesOf(recoverable)) {
      const sig = await predca.sendOwnerIxs(
        batch.map((row) => closePriceRefInstruction(pid, publicKey, row.pubkey)),
        "deposits",
      );
      if (!sig) return;
    }
    setConfirming(false);
    setReload((n) => n + 1);
  }

  return (
    <section className="space-y-3 rounded-lg border border-[#1e2633] bg-[#141820] p-5">
      <h2 className="text-[11px] uppercase tracking-[0.15em] text-[#2dd4bf]">{t("settings.deposits.title")}</h2>
      <p className="text-xs text-[#8b95a8]">{t("settings.deposits.note")}</p>
      {rows.length === 0 ? (
        <p className="text-xs text-[#8b95a8]">{t("settings.deposits.empty")}</p>
      ) : (
        <ul className="space-y-2 text-xs text-[#e8eef5]">
          {rows.map((row) => (
            <li key={row.pubkey.toBase58()} className="border-t border-[#1e2633] pt-2">
              <p>{nameForMint(row.mint) ?? row.mint}</p>
              <p className="text-[#8b95a8]">
                {row.lamports} lamports · {lamportsToSol(row.lamports).toFixed(9)} SOL ·{" "}
                {warsawTime(Number(row.lastBuyTs), lang)}
              </p>
              <p className="text-[#fbbf24]">
                {row.statuses.map((status) => t(`settings.deposits.${status}`)).join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-[#c5cedb]">
        {t("settings.deposits.sum")}: {sum} lamports · {lamportsToSol(sum).toFixed(9)} SOL
      </p>
      {confirming ? (
        <div className="space-y-2 rounded border border-[#fbbf2466] p-3 text-xs text-[#fbbf24]">
          <ul>
            {recoverable.map((row) => (
              <li key={row.pubkey.toBase58()}>
                {nameForMint(row.mint) ?? row.mint} · {lamportsToSol(row.lamports).toFixed(9)} SOL
              </li>
            ))}
          </ul>
          <p>
            {recoverSum} lamports · {lamportsToSol(recoverSum).toFixed(9)} SOL
          </p>
          <p>{t("settings.deposits.reset")}</p>
          <button
            type="button"
            disabled={predca.txPending || recoverable.length === 0}
            onClick={() => void recover()}
            className="rounded border border-[#fbbf2466] px-3 py-1.5 text-[10px] uppercase tracking-wider"
          >
            {t("settings.deposits.recover")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={recoverable.length === 0 || predca.txPending}
          onClick={() => setConfirming(true)}
          className="rounded border border-[#fbbf2466] px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#fbbf24] disabled:opacity-40"
        >
          {t("settings.deposits.recover")}
        </button>
      )}
    </section>
  );
}
