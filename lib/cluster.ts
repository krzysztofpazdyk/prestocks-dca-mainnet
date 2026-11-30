/**
 * Cluster switch for this repo.
 * Unset or anything other than `mainnet` stays devnet.
 * Mainnet is never the default.
 */

/**
 * Values Next can inline. Each field is its own `process.env.NAME` read.
 * A default of `process.env` stays a dynamic object (`e=r.env`) and the
 * client bundle never sees NEXT_PUBLIC_*.
 * This module stays free of `@/` imports so `next.config.ts` can load it.
 */
export const BUILD_ENV = {
  NEXT_PUBLIC_CLUSTER: process.env.NEXT_PUBLIC_CLUSTER,
  NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
  NEXT_PUBLIC_USDC_MINT: process.env.NEXT_PUBLIC_USDC_MINT,
  NEXT_PUBLIC_PREDCA_PROGRAM_ID: process.env.NEXT_PUBLIC_PREDCA_PROGRAM_ID,
  NEXT_PUBLIC_PRIVY_APP_ID: process.env.NEXT_PUBLIC_PRIVY_APP_ID,
  NEXT_PUBLIC_SOLANA_RPC: process.env.NEXT_PUBLIC_SOLANA_RPC,
  NEXT_PUBLIC_ALLOW_LOCAL_RPC: process.env.NEXT_PUBLIC_ALLOW_LOCAL_RPC,
  NODE_ENV: process.env.NODE_ENV,
};

export type ClusterName = "mainnet" | "devnet";

export type ConfigIssue =
  | "local-rpc-in-production"
  | "missing-program-id"
  | "missing-rpc"
  | "rpc-not-https"
  | "rpc-not-helius";

type Env = Record<string, string | undefined>;

export function activeCluster(env: Env = BUILD_ENV): ClusterName {
  return (env.NEXT_PUBLIC_CLUSTER ?? "").trim().toLowerCase() === "mainnet"
    ? "mainnet"
    : "devnet";
}

export function isMainnetCluster(env: Env = BUILD_ENV): boolean {
  return activeCluster(env) === "mainnet";
}

/** Nav pill. MAINNET only when the cluster env says so. */
export function networkBadgeLabel(env: Env = BUILD_ENV): "MAINNET" | "DEVNET" {
  return isMainnetCluster(env) ? "MAINNET" : "DEVNET";
}

export function productionLocalRpcError(env: Env = BUILD_ENV): ConfigIssue | null {
  if (env.NODE_ENV === "production" && env.NEXT_PUBLIC_ALLOW_LOCAL_RPC === "1") {
    return "local-rpc-in-production";
  }
  return null;
}

function heliusHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "helius-rpc.com" || host.endsWith(".helius-rpc.com");
}

/**
 * Mainnet RPC must be https on *.helius-rpc.com.
 * http://127.0.0.1 is allowed only with NEXT_PUBLIC_ALLOW_LOCAL_RPC=1
 * and never in a production build.
 * Devnet keeps today's RPC (no extra host check).
 */
export function rpcUrlIssue(url: string, env: Env = BUILD_ENV): ConfigIssue | null {
  const prod = productionLocalRpcError(env);
  if (prod) return prod;
  if (!isMainnetCluster(env)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "rpc-not-https";
  }
  const local =
    env.NEXT_PUBLIC_ALLOW_LOCAL_RPC === "1" &&
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1";
  if (local) return null;
  if (parsed.protocol !== "https:") return "rpc-not-https";
  if (!heliusHost(parsed.hostname)) return "rpc-not-helius";
  return null;
}

/** Null when the app may talk to the network. */
export function mainnetConfigIssue(env: Env = BUILD_ENV): ConfigIssue | null {
  const prod = productionLocalRpcError(env);
  if (prod) return prod;
  if (!isMainnetCluster(env)) return null;
  if (!(env.NEXT_PUBLIC_PREDCA_PROGRAM_ID ?? "").trim()) return "missing-program-id";
  const rpc = (env.NEXT_PUBLIC_RPC_URL ?? "").trim();
  if (!rpc) return "missing-rpc";
  return rpcUrlIssue(rpc, env);
}

export function configIssueMessage(issue: ConfigIssue, locale: "pl" | "en" = "pl"): string {
  const pl: Record<ConfigIssue, string> = {
    "local-rpc-in-production":
      "Konfiguracja: flaga lokalnego RPC nie może być włączona w buildzie produkcyjnym.",
    "missing-program-id":
      "Konfiguracja: brak identyfikatora programu. Zakup i odczyty są wyłączone.",
    "missing-rpc": "Konfiguracja: brak adresu RPC. Zakup i odczyty są wyłączone.",
    "rpc-not-https": "Konfiguracja: RPC mainnet musi zaczynać się od https://.",
    "rpc-not-helius": "Konfiguracja: RPC mainnet musi wskazywać host *.helius-rpc.com.",
  };
  const en: Record<ConfigIssue, string> = {
    "local-rpc-in-production":
      "Configuration: the local RPC flag must not be set in a production build.",
    "missing-program-id":
      "Configuration: the program id is missing. Buys and reads are off.",
    "missing-rpc": "Configuration: the RPC URL is missing. Buys and reads are off.",
    "rpc-not-https": "Configuration: mainnet RPC must start with https://.",
    "rpc-not-helius": "Configuration: mainnet RPC host must be *.helius-rpc.com.",
  };
  return (locale === "en" ? en : pl)[issue];
}

/**
 * Gate before any fetch. A configuration problem returns the message and
 * does not call `fetchImpl`.
 */
export function bootCluster(
  env: Env = BUILD_ENV,
  fetchImpl?: typeof fetch,
): { ok: true } | { ok: false; issue: ConfigIssue; message: string } {
  const issue = mainnetConfigIssue(env);
  if (!issue) return { ok: true };
  void fetchImpl;
  return { ok: false, issue, message: configIssueMessage(issue) };
}
