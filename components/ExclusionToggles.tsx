"use client";

import { useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useI18n } from "@/lib/i18n";
import { usePredca } from "@/lib/hooks/usePredca";
import { useTokenRegistry } from "@/lib/hooks/useTokenRegistry";
import { excludeBit } from "@/lib/exclude-flags";
import { bitmapWithBit, emptyExcludeBitmap, setExclusionsInstruction } from "@/lib/mainnet-ix";
import { programId, userConfigPda } from "@/lib/predca";
import { isMainnetCluster } from "@/lib/cluster";

export function ExclusionToggles() {
  const { t } = useI18n();
  const { publicKey } = useWallet();
  const predca = usePredca();
  const registry = useTokenRegistry();
  const chain = predca.config?.excludeBitmap ?? emptyExcludeBitmap();
  const [draft, setDraft] = useState<Uint8Array | null>(null);
  const bitmap = draft ?? chain;
  const dirty = useMemo(() => {
    if (!draft) return false;
    if (draft.length !== chain.length) return true;
    return draft.some((byte, index) => byte !== chain[index]);
  }, [draft, chain]);

  if (!isMainnetCluster() || registry.tokens.length === 0) return null;

  async function save() {
    if (!publicKey || predca.txPending) return;
    try {
      const signature = await predca.sendOwnerIxs(
        [
          setExclusionsInstruction(programId(), publicKey, userConfigPda(publicKey)[0], bitmap),
        ],
        "exclusions",
      );
      if (!signature) return;
      setDraft(null);
      void predca.refresh();
    } catch {
      // A rejected signature leaves the draft so the same boxes can be sent again.
    }
  }

  return (
    <div className="space-y-2 border-t border-[#1e2633] pt-3">
      {registry.tokens.map((token) => {
        const on = excludeBit(bitmap, token.index);
        const labelId = `exclude-token-${token.index}`;
        return (
          <div key={token.mint} className="flex min-h-11 items-center justify-between gap-3 text-xs text-[#c5cedb]">
            <span id={labelId}>
              {token.name}
              {token.active ? "" : ` · ${t("settings.deposits.retired")}`}
            </span>
            <input
              type="checkbox"
              aria-labelledby={labelId}
              checked={on}
              onChange={() => setDraft(bitmapWithBit(bitmap, token.index, !on))}
            />
          </div>
        );
      })}
      <button
        type="button"
        disabled={!dirty || !publicKey || predca.txPending}
        onClick={() => {
          void save();
        }}
        className="min-h-11 w-full rounded border border-[#2dd4bf44] px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#2dd4bf] disabled:opacity-40"
      >
        {t("settings.exclusionsSave")}
      </button>
    </div>
  );
}
