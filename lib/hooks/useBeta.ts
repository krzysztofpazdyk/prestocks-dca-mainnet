"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import {
  betaSnapshot,
  readBeta,
  subscribeBeta,
  type BetaConnection,
  type BetaFlag,
} from "@/lib/beta-limits";

const BETA_POLL_MS = 60_000;

let readers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let active: BetaConnection | null = null;

function retain(connection: BetaConnection): () => void {
  readers += 1;
  active = connection;
  void readBeta(connection, { fresh: true });
  if (!timer) {
    timer = setInterval(() => {
      if (active) void readBeta(active, { fresh: true });
    }, BETA_POLL_MS);
  }
  return () => {
    readers -= 1;
    if (readers <= 0) {
      readers = 0;
      if (timer) clearInterval(timer);
      timer = null;
      active = null;
    }
  };
}

/** Chain `beta`. `null` means unknown. The banner and the automaton treat that as beta. */
export function useBeta(): { beta: BetaFlag; refresh: () => Promise<BetaFlag> } {
  const { connection } = useConnection();
  const beta = useSyncExternalStore(subscribeBeta, betaSnapshot, () => null);
  useEffect(() => retain(connection), [connection]);
  return {
    beta,
    refresh: () => readBeta(connection, { fresh: true }),
  };
}
