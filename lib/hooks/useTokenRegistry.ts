"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { isMainnetCluster } from "@/lib/cluster";
import {
  loadTokenRegistry,
  registrySnapshot,
  subscribeTokenRegistry,
  type TokenRegistry,
} from "@/lib/token-registry";

export function useTokenRegistry(): TokenRegistry {
  const { connection } = useConnection();
  const snapshot = useSyncExternalStore(subscribeTokenRegistry, registrySnapshot, registrySnapshot);
  useEffect(() => {
    if (!isMainnetCluster()) return;
    void loadTokenRegistry(connection);
  }, [connection]);
  return snapshot;
}
