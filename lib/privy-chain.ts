/**
 * Privy Solana chain follows NEXT_PUBLIC_CLUSTER.
 * Unset cluster is devnet. Mainnet is never the default.
 */

import {
  BUILD_ENV,
  activeCluster,
  isMainnetCluster,
  rpcUrlIssue,
  type ClusterName,
} from "@/lib/cluster";

const PUBLIC_DEVNET_HTTP = "https://api.devnet.solana.com";
const PUBLIC_DEVNET_WS = "wss://api.devnet.solana.com";

type Env = Record<string, string | undefined>;

/** Public App ID. Empty until set. Never an App Secret. */
export function privyAppId(env: Env = BUILD_ENV): string {
  return (env.NEXT_PUBLIC_PRIVY_APP_ID ?? "").trim();
}

export function privySolanaChain(env: Env = BUILD_ENV): "solana:mainnet" | "solana:devnet" {
  return activeCluster(env) === "mainnet" ? "solana:mainnet" : "solana:devnet";
}

function toWs(httpUrl: string): string {
  if (httpUrl.startsWith("https://")) return `wss://${httpUrl.slice("https://".length)}`;
  if (httpUrl.startsWith("http://")) return `ws://${httpUrl.slice("http://".length)}`;
  return httpUrl;
}

/**
 * RPC endpoints for the active cluster.
 * Mainnet uses NEXT_PUBLIC_RPC_URL only (Helius, or local when the flag allows).
 * It does not fall back to a public devnet RPC.
 * Devnet keeps the previous rule: https env URL, otherwise public devnet.
 */
export function privyRpcEndpoints(
  env: Env = BUILD_ENV,
): { http: string; ws: string } | null {
  if (isMainnetCluster(env)) {
    const url = (env.NEXT_PUBLIC_RPC_URL ?? "").trim();
    if (!url || rpcUrlIssue(url, env)) return null;
    return { http: url, ws: toWs(url) };
  }
  const fromEnv = (env.NEXT_PUBLIC_RPC_URL || env.NEXT_PUBLIC_SOLANA_RPC || "").trim();
  if (fromEnv.startsWith("https://")) {
    return { http: fromEnv, ws: toWs(fromEnv) };
  }
  return { http: PUBLIC_DEVNET_HTTP, ws: PUBLIC_DEVNET_WS };
}

export function clusterName(env: Env = BUILD_ENV): ClusterName {
  return activeCluster(env);
}
