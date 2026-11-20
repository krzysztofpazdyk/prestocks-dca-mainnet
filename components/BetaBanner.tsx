"use client";

import { useEffect, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { betaBannerText, betaCostText } from "@/lib/beta-limits";
import { useBeta } from "@/lib/hooks/useBeta";
import { fetchSolUsd } from "@/lib/jup-prices";
import { useI18n } from "@/lib/i18n";
import { tokenAtaRentLamports } from "@/lib/rent-quote";

const COST_POLL_MS = 60_000;

/**
 * Shown while beta is on, and while the mode is still unknown.
 * Hidden only when the chain says beta is off. Rent and the SOL price
 * are read live. A failed read drops the numbers.
 */
export function BetaBanner({ feeUsd }: { feeUsd: number | null }) {
  const { connection } = useConnection();
  const { beta } = useBeta();
  const { locale } = useI18n();
  const [rentLamports, setRentLamports] = useState<number | null>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const copyLocale = locale === "en" ? "en" : "pl";
  const text = betaBannerText(copyLocale, beta);

  useEffect(() => {
    if (beta === false) return;
    let cancel = false;
    async function load() {
      try {
        const rent = await tokenAtaRentLamports(connection);
        if (!cancel) setRentLamports(Number.isFinite(rent) ? rent : null);
      } catch {
        if (!cancel) setRentLamports(null);
      }
      const sol = await fetchSolUsd();
      if (!cancel) setSolUsd(sol);
    }
    void load();
    const id = setInterval(() => {
      void load();
    }, COST_POLL_MS);
    return () => {
      cancel = true;
      clearInterval(id);
    };
  }, [beta, connection]);

  if (!text) return null;
  const cost = betaCostText({
    locale: copyLocale,
    rentLamports,
    solUsd,
    feeUsd,
  });
  return (
    <div className="rounded border border-[#fbbf2444] bg-[#141820] px-4 py-3 text-sm leading-relaxed text-[#fbbf24]">
      <p>{text}</p>
      <p className="mt-1 text-xs leading-relaxed text-[#c5cedb]">{cost}</p>
    </div>
  );
}
