"use client";

import { priceLimitAlert, type PriceLimitEntry } from "@/lib/price-limit";
import { tokenByMint } from "@/lib/token-registry";

export function PriceLimitNotice({
  mint,
  name,
  entry,
  locale,
}: {
  mint: string;
  name?: string | null;
  entry: PriceLimitEntry | null | undefined;
  locale: "pl" | "en";
}) {
  const token = name || tokenByMint(mint)?.name || mint;
  const alert = priceLimitAlert({ token, entry, locale });
  if (!alert) return null;
  const image = tokenByMint(mint)?.image;
  return (
    <div
      role="alert"
      className="mt-2 flex gap-2 rounded border border-[#fbbf2466] bg-[#fbbf2418] px-3 py-2 text-sm text-[#fbbf24]"
    >
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" className="mt-0.5 h-4 w-4 rounded-full" />
      ) : (
        <span className="mt-0.5 h-4 w-4 shrink-0 rounded-full bg-[#3a2a12]" aria-hidden />
      )}
      <p>
        <strong className="block">{alert.lead}</strong>
        <span>{alert.rest}</span>
      </p>
    </div>
  );
}
