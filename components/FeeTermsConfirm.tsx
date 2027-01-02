"use client";

import { useState } from "react";
import { showFeeConsentPrompt } from "@/lib/keeper-client";
import { useAutoWeeklyBuy } from "@/lib/hooks/useAutoWeeklyBuy";
import { useI18n } from "@/lib/i18n";

/**
 * One confirmation and one signature for an already-on auto-buy that has no v2 consent.
 * It does not cover the page, so disable and withdraw stay usable.
 */
export function FeeTermsConfirm() {
  const autoBuy = useAutoWeeklyBuy();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  if (!showFeeConsentPrompt(autoBuy.enabled, autoBuy.feeConsentRequired)) return null;
  return (
    <div
      role="region"
      aria-label={t("settings.autoWeeklyFeeTerms")}
      className="border-b border-[#2dd4bf33] bg-[#141820] px-4 py-3"
    >
      <p className="text-center text-sm leading-relaxed text-[#c5cedb]">
        {t("settings.autoWeeklyFeeTerms")}
      </p>
      <div className="mt-2 flex justify-center">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void autoBuy.acceptFeeTerms().finally(() => setBusy(false));
          }}
          className="rounded border border-[#2dd4bf66] bg-[#0c0e12] px-4 py-2 text-[10px] uppercase tracking-wider text-[#2dd4bf] hover:bg-[#2dd4bf11] disabled:opacity-40"
        >
          {t("settings.autoWeeklyConfirmOk")}
        </button>
      </div>
    </div>
  );
}
