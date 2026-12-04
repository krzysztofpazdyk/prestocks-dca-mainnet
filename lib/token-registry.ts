/**
 * Session registry of the on-chain MintList.
 * Names and images come from Token-2022 metadata. Prices are not stored.
 * A missing account is an empty list. There is no fallback list.
 */

import { PublicKey } from "@solana/web3.js";
import { decodeMintList, mintListPda, type MintListEntry } from "@/lib/mint-list";
import { PREDCA_MAINNET_PROGRAM } from "@/lib/program-ids";
import {
  displayNameFromMetadata,
  parseTokenMetadata,
  symbolFromName,
} from "@/lib/token-metadata";

const TTL_MS = 45_000;

const PALETTE = [
  "#14b8a6",
  "#8b5cf6",
  "#22d3ee",
  "#a78bfa",
  "#2dd4bf",
  "#67e8f9",
  "#c4b5fd",
  "#5eead4",
  "#f59e0b",
  "#fb7185",
];

export type RegistryToken = {
  mint: string;
  index: number;
  active: boolean;
  name: string;
  symbol: string;
  image: string | null;
  externalUrl: string | null;
};

export type RegistryStatus = "ready" | "missing" | "empty" | "error";

export type TokenRegistry = {
  status: RegistryStatus;
  tokens: RegistryToken[];
  fetchedAt: number;
};

export type RegistryAccount = {
  data: Uint8Array;
  owner?: PublicKey | string;
  lamports?: number;
};

export type RegistryConnection = {
  getAccountInfo(pubkey: PublicKey): Promise<RegistryAccount | null>;
  getMultipleAccountsInfo(pubkeys: PublicKey[]): Promise<(RegistryAccount | null)[]>;
};

type MetaJson = { image?: unknown; external_url?: unknown };

let current: TokenRegistry = { status: "missing", tokens: [], fetchedAt: 0 };
let inflight: Promise<TokenRegistry> | null = null;
const listeners = new Set<() => void>();

function publish(next: TokenRegistry): void {
  current = next;
  for (const listener of listeners) listener();
}

export function registrySnapshot(): TokenRegistry {
  return current;
}

export function subscribeTokenRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetTokenRegistry(): void {
  inflight = null;
  publish({ status: "missing", tokens: [], fetchedAt: 0 });
}

export function installTokenRegistry(
  tokens: RegistryToken[],
  status: RegistryStatus = "ready",
): void {
  inflight = null;
  publish({ status, tokens, fetchedAt: Date.now() });
}

export function colorForMint(mint: string): string {
  let hash = 0;
  for (let i = 0; i < mint.length; i++) hash = (hash * 33 + mint.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function activeTokens(): RegistryToken[] {
  return current.tokens.filter((token) => token.active);
}

export function walletTokens(): RegistryToken[] {
  return current.tokens;
}

export function tokenByMint(mint: string): RegistryToken | null {
  return current.tokens.find((token) => token.mint === mint) ?? null;
}

export function nameForMint(mint: string): string | null {
  return tokenByMint(mint)?.name ?? null;
}

export function mintForName(name: string): string | null {
  const want = canonicalToken(name);
  const found = current.tokens.find((token) => canonicalToken(token.name) === want);
  return found?.mint ?? null;
}

export function tokenByCanonical(name: string): RegistryToken | null {
  const want = canonicalToken(name);
  return current.tokens.find((token) => canonicalToken(token.name) === want) ?? null;
}

export function isListedMint(mint: string): boolean {
  return tokenByMint(mint) != null;
}

export function isActiveMint(mint: string): boolean {
  return tokenByMint(mint)?.active === true;
}

export function canonicalToken(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function placeholderName(mint: string): string {
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

async function readMetaJson(
  uri: string,
  fetchImpl: typeof fetch,
): Promise<{ image: string | null; externalUrl: string | null }> {
  if (!uri.startsWith("https://")) return { image: null, externalUrl: null };
  try {
    const res = await fetchImpl(uri, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { image: null, externalUrl: null };
    const json = (await res.json()) as MetaJson;
    return {
      image: typeof json.image === "string" && json.image ? json.image : null,
      externalUrl: typeof json.external_url === "string" && json.external_url ? json.external_url : null,
    };
  } catch {
    return { image: null, externalUrl: null };
  }
}

async function tokenFromEntry(
  entry: MintListEntry,
  account: RegistryAccount | null,
  fetchImpl: typeof fetch,
): Promise<RegistryToken> {
  const mint = entry.mint.toBase58();
  const meta = account ? parseTokenMetadata(account.data) : null;
  const name = meta ? displayNameFromMetadata(meta.name) || placeholderName(mint) : placeholderName(mint);
  const symbol = meta?.symbol?.trim() ? meta.symbol.trim() : symbolFromName(name);
  const remote = meta?.uri ? await readMetaJson(meta.uri, fetchImpl) : { image: null, externalUrl: null };
  return {
    mint,
    index: entry.index,
    active: entry.active,
    name,
    symbol,
    image: remote.image,
    externalUrl: remote.externalUrl,
  };
}

async function loadFresh(
  connection: RegistryConnection,
  now: number,
  fetchImpl: typeof fetch,
  programId: PublicKey,
): Promise<TokenRegistry> {
  try {
    const info = await connection.getAccountInfo(mintListPda(programId));
    if (!info) {
      const next: TokenRegistry = { status: "missing", tokens: [], fetchedAt: now };
      publish(next);
      return next;
    }
    const decoded = decodeMintList(info.data);
    if (!decoded) {
      const next: TokenRegistry = { status: "error", tokens: [], fetchedAt: now };
      publish(next);
      return next;
    }
    if (decoded.entries.length === 0) {
      const next: TokenRegistry = { status: "empty", tokens: [], fetchedAt: now };
      publish(next);
      return next;
    }
    const accounts = await connection.getMultipleAccountsInfo(decoded.entries.map((entry) => entry.mint));
    const tokens = await Promise.all(
      decoded.entries.map((entry, index) => tokenFromEntry(entry, accounts[index] ?? null, fetchImpl)),
    );
    const next: TokenRegistry = { status: "ready", tokens, fetchedAt: now };
    publish(next);
    return next;
  } catch {
    const next: TokenRegistry = { status: "error", tokens: [], fetchedAt: now };
    publish(next);
    return next;
  }
}

export async function loadTokenRegistry(
  connection: RegistryConnection,
  opts?: { fresh?: boolean; now?: number; fetchImpl?: typeof fetch; programId?: PublicKey },
): Promise<TokenRegistry> {
  const now = opts?.now ?? Date.now();
  if (
    !opts?.fresh &&
    current.fetchedAt > 0 &&
    now >= current.fetchedAt &&
    now - current.fetchedAt < TTL_MS
  ) {
    return current;
  }
  if (inflight && !opts?.fresh) return inflight;
  const pending = loadFresh(
    connection,
    now,
    opts?.fetchImpl ?? fetch,
    opts?.programId ?? new PublicKey(PREDCA_MAINNET_PROGRAM),
  ).finally(() => {
    inflight = null;
  });
  inflight = pending;
  return pending;
}
