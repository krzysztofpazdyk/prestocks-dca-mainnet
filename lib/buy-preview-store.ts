/** In-memory buy preview. Not localStorage. Not a price cache. */

import type { BuyPreviewLine } from "@/lib/owner-buy";

export type StoredBuyPreview = {
  lines: BuyPreviewLine[];
  at: number;
};

let current: StoredBuyPreview | null = null;
const listeners = new Set<() => void>();

export function setBuyPreview(next: StoredBuyPreview | null): void {
  current = next;
  for (const listener of listeners) listener();
}

export function getBuyPreview(): StoredBuyPreview | null {
  return current;
}

export function subscribeBuyPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
