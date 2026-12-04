"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { describeAutoRun } from "@/lib/auto-run-result";
import { isMainnetCluster } from "@/lib/cluster";
import { PRESTOCKS_URL } from "@/lib/disclosures";
import { useAutoWeeklyBuy } from "@/lib/hooks/useAutoWeeklyBuy";
import { useBeta } from "@/lib/hooks/useBeta";
import { useIsClient } from "@/lib/hooks/useIsClient";
import { executedBuyPriceUsd } from "@/lib/mainnet-card";
import { openManualRetry } from "@/lib/mainnet-buy-guard";
import { progressLabel, type RunSnap } from "@/lib/owner-buy";
import { getBuyPreview, subscribeBuyPreview } from "@/lib/buy-preview-store";
import { lamportsToSol, onboardingRent, type OnboardingRent } from "@/lib/rent-quote";
import { readRiskAck, riskAckRevision, subscribeRiskAck, writeRiskAck } from "@/lib/risk-ack";
import { useI18n } from "@/lib/i18n";
import { nameForMint } from "@/lib/universe";
import { usePredca } from "@/lib/hooks/usePredca";
import { useTokenRegistry } from "@/lib/hooks/useTokenRegistry";
import { PriceLimitNotice } from "@/components/PriceLimitNotice";

function solText(lamports: number | null): string {
  if (lamports == null) return "…";
  return lamportsToSol(lamports).toFixed(7);
}

export function MainnetPanels({ owner }: { owner: string | null }) {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const predca = usePredca();
  const { beta } = useBeta();
  const preview = useSyncExternalStore(subscribeBuyPreview, getBuyPreview, () => null);
  const isClient = useIsClient();
  const riskRev = useSyncExternalStore(subscribeRiskAck, riskAckRevision, () => 0);
  const auto = useAutoWeeklyBuy();
  const registry = useTokenRegistry();
  const [rent, setRent] = useState<OnboardingRent | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const lang = locale === "en" ? "en" : "pl";
  const acked = isClient && riskRev >= 0 && owner != null && readRiskAck(localStorage, owner);

  useEffect(() => {
    if (!isMainnetCluster()) return;
    let cancelled = false;
    void onboardingRent(connection).then((next) => {
      if (!cancelled) setRent(next);
    }).catch(() => {
      if (!cancelled) setRent(null);
    });
    return () => {
      cancelled = true;
    };
  }, [connection]);

  if (!isMainnetCluster()) return null;

  const card = predca.config?.mainnet ?? null;
  const snap: RunSnap | null = card
    ? {
        hasRun: card.hasRun,
        runIndex: card.runIndex,
        runStatus: card.runStatus,
        runOrigin: card.runOrigin,
        runOpenTs: card.runOpenTs,
        runMints: card.runMints.map((mint) => mint.toBase58()),
        legsDone: card.legsDone,
        weeklyBudget: BigInt(predca.config?.weeklyBudgetUsdc?.toString() ?? "0"),
        maxSlippageBps: card.maxSlippageBps,
      }
    : null;
  const autoView = describeAutoRun({
    card: card
      ? {
          hasRun: card.hasRun,
          runStatus: card.runStatus,
          runOrigin: card.runOrigin,
          runMints: card.runMints.map((mint) => mint.toBase58()),
          legsDone: card.legsDone,
          legRentUsdc: card.legRentUsdc,
        }
      : null,
    lastPass: auto.lastPass,
    locale: lang,
    nextAtMs: auto.nextAt,
    beta,
  });
  const progress = snap && !autoView.partialHeadline ? progressLabel(snap, lang) : null;
  const retryOpen = openManualRetry(snap);
  const priceDown = predca.jupPrices.source === "unavailable";

  function acceptRisks() {
    if (!owner || typeof localStorage === "undefined") return;
    writeRiskAck(localStorage, owner);
  }

  async function activate() {
    if (picked.length === 0) return;
    setBusy("activate");
    setNote(null);
    try {
      const sig = await predca.activateTokens(picked);
      setNote(sig);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function retryMissing() {
    if (!retryOpen || !snap) return;
    setBusy("retry");
    setNote(null);
    try {
      await predca.simulateBuy(snap.runMints, "retry");
      setNote(predca.lastTxError());
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function signBuy() {
    setBusy("sign");
    setNote(null);
    try {
      const sig = await predca.signMainnetBuy();
      setNote(sig ?? predca.lastTxError());
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function closeEmpty() {
    if (picked.length === 0) return;
    setBusy("close");
    setNote(null);
    try {
      const sig = await predca.closeEmptyTokens(picked);
      setNote(sig);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {priceDown ? (
        <p className="rounded border border-[#f8717144] bg-[#141820] px-4 py-3 text-sm text-[#f87171]">
          {t("mainnet.priceUnavailable")}
        </p>
      ) : null}

      <details className="rounded-lg border border-[#fbbf2444] bg-[#141820] p-5" open>
        <summary className="cursor-pointer text-[11px] uppercase tracking-[0.15em] text-[#fbbf24]">
          {t("mainnet.risksTitle")}
        </summary>
        <p className="mt-2 text-sm leading-relaxed text-[#e8eef5]">{t("mainnet.risksBody")}</p>
        <a
          className="mt-2 inline-block text-xs text-[#2dd4bf] underline"
          href={PRESTOCKS_URL}
          target="_blank"
          rel="noreferrer"
        >
          {PRESTOCKS_URL}
        </a>
        {acked ? (
          <p className="mt-3 text-xs text-[#2dd4bf]">{t("mainnet.risksAck")}</p>
        ) : (
          <button
            type="button"
            onClick={acceptRisks}
            disabled={!owner}
            className="mt-3 rounded border border-[#fbbf2466] px-3 py-1.5 text-xs uppercase tracking-wider text-[#fbbf24] disabled:opacity-40"
          >
            {t("mainnet.risksAck")}
          </button>
        )}
      </details>

      <section className="rounded-lg border border-[#1e2633] bg-[#141820] p-5">
        <h2 className="text-[11px] uppercase tracking-[0.15em] text-[#a78bfa]">
          {t("mainnet.rentTitle")}
        </h2>
        <p className="mt-2 text-xs text-[#8b95a8]">{t("mainnet.rentNote")}</p>
        <ul className="mt-2 space-y-1 text-sm text-[#e8eef5]">
          <li>UserConfig: {solText(rent?.userConfigLamports ?? null)} SOL</li>
          <li>USDC vault: {solText(rent?.vaultLamports ?? null)} SOL</li>
          <li>
            {t("mainnet.activateHint", { sol: solText(rent?.tokenAtaLamports ?? null) })}
          </li>
        </ul>
      </section>

      <section className="rounded-lg border border-[#1e2633] bg-[#141820] p-5">
        <h2 className="mb-2 text-[11px] uppercase tracking-[0.15em] text-[#a78bfa]">
          {t("mainnet.activate")}
        </h2>
        <p className="mb-2 text-sm leading-relaxed text-[#e8eef5]">{t("mainnet.feeDisclosure")}</p>
        {registry.status !== "ready" ? (
          <p className="mb-2 text-sm text-[#fbbf24]">{t("tokens.listUnavailable")}</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {registry.tokens.filter((token) => token.active).map((token) => {
            const name = token.name;
            const on = picked.includes(name);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setPicked((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))
                }
                className={`rounded border px-2 py-1 text-[10px] uppercase tracking-wider ${
                  on ? "border-[#2dd4bf66] text-[#2dd4bf]" : "border-[#1e2633] text-[#8b95a8]"
                }`}
              >
                {name}
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={picked.length === 0 || busy != null}
            onClick={() => void activate()}
            className="rounded border border-[#2dd4bf44] px-3 py-1.5 text-xs uppercase tracking-wider text-[#2dd4bf] disabled:opacity-40"
          >
            {t("mainnet.activate")}
          </button>
          <button
            type="button"
            disabled={picked.length === 0 || busy != null}
            onClick={() => void closeEmpty()}
            className="rounded border border-[#1e2633] px-3 py-1.5 text-xs uppercase tracking-wider text-[#8b95a8] disabled:opacity-40"
          >
            {t("mainnet.closeEmpty")}
          </button>
          <button
            type="button"
            disabled={!retryOpen || busy != null}
            onClick={() => void retryMissing()}
            className="rounded border border-[#1e2633] px-3 py-1.5 text-xs uppercase tracking-wider text-[#8b95a8] disabled:opacity-40"
          >
            {t("mainnet.retry")}
          </button>
        </div>
        <p className="mt-2 text-[10px] text-[#8b95a8]">{t("mainnet.closeBlocked")}</p>
        {note ? <p className="mt-2 text-xs text-[#c5cedb]">{note}</p> : null}
      </section>

      {progress ? (
        <p className="rounded border border-[#1e2633] bg-[#141820] px-4 py-3 text-sm text-[#e8eef5]">
          {progress}
        </p>
      ) : null}

      {preview && preview.lines.length > 0 ? (
        <section className="rounded-lg border border-[#2dd4bf33] bg-[#141820] p-5">
          <h2 className="text-[11px] uppercase tracking-[0.15em] text-[#2dd4bf]">
            {t("mainnet.previewTitle")}
          </h2>
          {preview.supersedes ? (
            <p className="mt-2 text-sm text-[#e8eef5]">{t("mainnet.supersedes")}</p>
          ) : null}
          {preview.manualIsNewTrio ? (
            <p className="mt-2 text-sm text-[#e8eef5]">{t("mainnet.manualFresh")}</p>
          ) : null}
          <ul className="mt-3 space-y-3">
            {preview.lines.map((line) => (
              <li key={`${line.mint}-${line.leg}`} className="text-sm text-[#e8eef5]">
                {line.skipped ? (
                  <p>
                    {line.name}: {line.skipReason}
                  </p>
                ) : (
                  <>
                    <p>
                      {line.name}: {line.usdc.toFixed(2)} USDC → {line.uiTokens.toFixed(6)} / min {line.minUiTokens.toFixed(6)}
                    </p>
                    <p className="text-xs text-[#8b95a8]">
                      {t("mainnet.feeIncluded")}
                      {line.effectivePrice != null ? ` · ${line.effectivePrice.toFixed(4)} USD` : ""}
                      {line.usdPrice != null ? ` · ${line.usdPrice.toFixed(4)} USD` : ""}
                    </p>
                    <p className="text-xs text-[#8b95a8]">
                      {t("mainnet.networkFee")}: {solText(line.networkFeeLamports)} SOL
                      {line.ataRentLamports > 0
                        ? ` · ${t("mainnet.ataRent")}: ${solText(line.ataRentLamports)} SOL`
                        : ""}
                      {(line.priceRefRentLamports ?? 0) > 0
                        ? ` · ${t("mainnet.priceRefRent")}: ${solText(line.priceRefRentLamports ?? 0)} SOL`
                        : ""}
                    </p>
                    <p className="text-xs leading-relaxed text-[#c5cedb]">{line.feeText}</p>
                  </>
                )}
              </li>
            ))}
          </ul>
          {preview.lines.some((line) => !line.skipped) ? (
            <button
              type="button"
              disabled={busy != null}
              onClick={() => void signBuy()}
              className="mt-3 rounded border border-[#2dd4bf66] px-3 py-1.5 text-xs uppercase tracking-wider text-[#2dd4bf] disabled:opacity-40"
            >
              {t("mainnet.sign")}
            </button>
          ) : null}
        </section>
      ) : null}

      {autoView.noneHeadline || autoView.partialHeadline || autoView.rentLines.length > 0 || (card && card.hasRun) ? (
        <section className="rounded-lg border border-[#1e2633] bg-[#141820] p-5">
          <h2 className="text-[11px] uppercase tracking-[0.15em] text-[#a78bfa]">
            {locale === "en" ? "Purchases" : "Zakupy"}
          </h2>
          {autoView.noneHeadline ? (
            <p className="mt-2 text-sm text-[#e8eef5]">{autoView.noneHeadline}</p>
          ) : null}
          {autoView.partialHeadline ? (
            <p className="mt-2 text-sm text-[#e8eef5]">{autoView.partialHeadline}</p>
          ) : null}
          {autoView.skipped.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-[#c5cedb]">
              {autoView.skipped.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {autoView.vaultNote ? <p className="mt-2 text-sm text-[#e8eef5]">{autoView.vaultNote}</p> : null}
          {autoView.manualNote ? <p className="mt-2 text-sm text-[#e8eef5]">{autoView.manualNote}</p> : null}
          {autoView.rentLines.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-[#c5cedb]">
              {autoView.rentLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          <ul className="mt-2 space-y-1 text-xs text-[#c5cedb]">
            {card
              ? card.runMints.map((mint, index) => {
                  const done = (card.legsDone & (1 << index)) !== 0;
                  if (!done) return null;
                  const id = mint.toBase58();
                  const price = executedBuyPriceUsd(
                    card.legUsdcIn[index] ?? BigInt(0),
                    card.legOutRaw[index] ?? BigInt(0),
                    card.legUiMultiplierBits[index] ?? BigInt(0),
                  );
                  const origin = card.runOrigin === 2 ? (locale === "en" ? "manual" : "ręczny") : locale === "en" ? "auto" : "automatyczny";
                  return (
                    <li key={id}>
                      {nameForMint(id) ?? id}: {price != null ? `${price.toFixed(4)} USD` : "—"} · {origin}
                      {!autoView.partialHeadline && card.runStatus === 3 ? ` · ${t("mainnet.partial")}` : ""}
                      <PriceLimitNotice
                        mint={id}
                        name={nameForMint(id)}
                        entry={auto.priceLimits[id]}
                        locale={lang}
                      />
                    </li>
                  );
                })
              : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
