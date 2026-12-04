/**
 * Jupiter Price API v3 for the on-chain mint list plus SpaceX reference mints.
 * One unauthenticated request. A live read stays in memory for at most 30 seconds.
 * Failures return null prices (`unavailable`) and never throw. No localStorage prices.
 * Always read `usdPrice` (UI unit). Never `scaledUiConfig.usdPricePrescaled`.
 * SpaceX reference prices are SPCXx / SPCX `usdPrice` (already post 5:1 split).
 */

import { effectiveUiMultiplier, uiMultiplierFromMintAccount } from "@/lib/scaled-ui";
import { activeTokens } from "@/lib/token-registry";
import { REFERENCE_MINTS } from "@/lib/universe";

export const JUP_PRICE_DEFAULT = "https://api.jup.ag/price/v3";
/** Wrapped SOL mint. An identifier, not a price. */
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const JUP_CACHE_KEY = "noir3.predca.jupPrices.v2";
/** Display cache only. Never written to localStorage or sessionStorage. */
export const JUP_MEMORY_MAX_AGE_MS = 30_000;
export const JUP_RETRY_MS = 2000;
export const JUP_TIMEOUT_MS = 8000;

/** Price-cache span, multiplier day, and PnL jump window. Not a purchase-run window. */
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Maks. wiek wyceny, po którym premia = „brak danych”.
 * Siedem spółek: `stockData.updatedAt` tokena PreStocks.
 * SpaceX: `stockData.updatedAt` tokena SPCXx; gdy brak albo starszy niż 72 h — SPCX.
 */
export const STOCK_DATA_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const CACHE_MAX_AGE_MS = 7 * DAY_MS;
const JUMP_PCT = 0.3;
const PREMIUM_ABS_MAX = 80;
const LOW_LIQUIDITY_USD = 20_000;

export type JupQuote = {
  mint: string;
  name: string;
  usdPrice: number | null;
  stockPrice: number | null;
  stockUpdatedAt: number | null;
  /** SPCXx `usdPrice`. Null when that mint is missing. Other names stay null. */
  refUsdPrice: number | null;
  /** SPCXx `stockData.updatedAt`. Null when missing. */
  refUpdatedAt: number | null;
  /** Backup SPCX `usdPrice`, used when SPCXx is missing or older than 72 h. */
  refBackupUsdPrice: number | null;
  refBackupUpdatedAt: number | null;
  liquidityUsd: number | null;
  multiplierChange: boolean;
  /** Jupiter scaledUiConfig effective multiplier. 1 when the extension is absent. */
  uiMultiplier?: number;
  /** True only when this response included `scaledUiConfig`. A mint RPC read may fill the rest. */
  scaledUiFromJupiter?: boolean;
};

export type JupPrices = {
  quotes: Record<string, JupQuote>;
  fetchedAt: number;
  source: "live" | "cache" | "unavailable";
  suspect: string[];
  /** Names whose usdPrice was kept from a cache younger than 7 days. */
  carried: string[];
  /** Real read time of a carried price. Missing name → the response `fetchedAt`. */
  carriedAt?: Record<string, number>;
};

export type JupStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

export type FetchJupOptions = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Pass null to skip localStorage. Omit to use the browser store when present. */
  storage?: JupStorage | null;
  timeoutMs?: number;
};

type CachedJup = {
  quotes: Record<string, JupQuote>;
  fetchedAt: number;
  /** Last response that actually returned usdPrice for that name. */
  priceAt: Record<string, number>;
};

export function canonicalName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

export function quoteByName(
  quotes: Record<string, JupQuote>,
  name: string,
): JupQuote | undefined {
  if (quotes[name]) return quotes[name];
  const want = canonicalName(name);
  for (const [key, quote] of Object.entries(quotes)) {
    if (canonicalName(key) === want) return quote;
  }
  return undefined;
}

export function isLowLiquidity(q: JupQuote): boolean {
  return q.liquidityUsd != null && q.liquidityUsd < LOW_LIQUIDITY_USD;
}

function positive(v: unknown): number | null {
  if (typeof v === "boolean" || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function finiteNonNeg(v: unknown): number | null {
  if (typeof v === "boolean" || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function toMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string" && v.trim()) {
    const trimmed = v.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n)) return null;
      return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function multiplierChanging(scaled: unknown, now: number): boolean {
  if (!scaled || typeof scaled !== "object") return false;
  const at = toMs(
    (scaled as { newMultiplierEffectiveAt?: unknown }).newMultiplierEffectiveAt,
  );
  if (at == null) return false;
  return at > now || now - at < DAY_MS;
}

function referenceFor(
  name: string,
): { primary: string; backup: string } | undefined {
  const want = canonicalName(name);
  for (const [key, ref] of Object.entries(REFERENCE_MINTS)) {
    if (canonicalName(key) === want) return ref;
  }
  return undefined;
}

/** Reference-token point. `usdPrice` only — never `stockData.price` (pre-split equity quote). */
function referencePoint(row: unknown): { usdPrice: number | null; updatedAt: number | null } {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { usdPrice: null, updatedAt: null };
  }
  const rec = row as Record<string, unknown>;
  let updatedAt: number | null = null;
  const stock = rec.stockData;
  if (stock && typeof stock === "object" && !Array.isArray(stock)) {
    updatedAt = toMs((stock as Record<string, unknown>).updatedAt);
  }
  return { usdPrice: positive(rec.usdPrice), updatedAt };
}

function blankQuote(name: string, mint: string): JupQuote {
  return {
    mint,
    name,
    usdPrice: null,
    stockPrice: null,
    stockUpdatedAt: null,
    refUsdPrice: null,
    refUpdatedAt: null,
    refBackupUsdPrice: null,
    refBackupUpdatedAt: null,
    liquidityUsd: null,
    multiplierChange: false,
    uiMultiplier: 1,
    scaledUiFromJupiter: false,
  };
}

function parseOne(name: string, mint: string, row: unknown, now: number): JupQuote {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return blankQuote(name, mint);
  }
  const rec = row as Record<string, unknown>;
  const stock = rec.stockData;
  let stockPrice: number | null = null;
  let stockUpdatedAt: number | null = null;
  if (stock && typeof stock === "object" && !Array.isArray(stock)) {
    const s = stock as Record<string, unknown>;
    stockPrice = positive(s.price);
    stockUpdatedAt = toMs(s.updatedAt);
  }
  return {
    mint,
    name,
    usdPrice: positive(rec.usdPrice),
    stockPrice,
    stockUpdatedAt,
    refUsdPrice: null,
    refUpdatedAt: null,
    refBackupUsdPrice: null,
    refBackupUpdatedAt: null,
    liquidityUsd: finiteNonNeg(rec.liquidity),
    multiplierChange: multiplierChanging(rec.scaledUiConfig, now),
    uiMultiplier: effectiveUiMultiplier(rec.scaledUiConfig, now),
    scaledUiFromJupiter:
      rec.scaledUiConfig != null && typeof rec.scaledUiConfig === "object",
  };
}

/**
 * When Jupiter omitted `scaledUiConfig`, read the mint account once.
 * The shared 30s price cache is not rewritten.
 */
export async function applyMintUiMultipliers(
  prices: JupPrices,
  readMint: (mint: string) => Promise<Uint8Array | null>,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<JupPrices> {
  const quotes: Record<string, JupQuote> = {};
  await Promise.all(
    Object.entries(prices.quotes).map(async ([name, quote]) => {
      if (quote.scaledUiFromJupiter) {
        quotes[name] = quote;
        return;
      }
      let data: Uint8Array | null = null;
      try {
        data = await readMint(quote.mint);
      } catch {
        data = null;
      }
      if (!data) {
        quotes[name] = quote;
        return;
      }
      quotes[name] = {
        ...quote,
        uiMultiplier: uiMultiplierFromMintAccount(data, nowSec),
      };
    }),
  );
  return { ...prices, quotes };
}

/** Quotes for every active mint on the loaded list. Mints outside the list are ignored. */
export function parseJupResponse(raw: unknown, now: number): Record<string, JupQuote> {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, JupQuote> = {};
  for (const token of activeTokens()) {
    const { name, mint } = token;
    const quote = parseOne(name, mint, src[mint], now);
    const ref = referenceFor(name);
    if (ref) {
      const primary = referencePoint(src[ref.primary]);
      const backup = referencePoint(src[ref.backup]);
      quote.refUsdPrice = primary.usdPrice;
      quote.refUpdatedAt = primary.updatedAt;
      quote.refBackupUsdPrice = backup.usdPrice;
      quote.refBackupUpdatedAt = backup.updatedAt;
    }
    out[name] = quote;
  }
  return out;
}

export function emptyJupPrices(now = 0): JupPrices {
  return {
    quotes: parseJupResponse(null, now),
    fetchedAt: now,
    source: "live",
    suspect: [],
    carried: [],
  };
}

function pricedWithin(
  price: number | null,
  updatedAt: number | null,
  now: number,
): number | null {
  if (price == null || updatedAt == null) return null;
  if (now - updatedAt > STOCK_DATA_MAX_AGE_MS) return null;
  return price;
}

/**
 * Denominator of the premium.
 * SpaceX: fresh SPCXx `usdPrice`, else fresh SPCX. Never the frozen PreStocks stock quote.
 * Other names: fresh PreStocks `stockData.price`.
 */
export function premiumBasisUsd(q: JupQuote, now: number): number | null {
  if (referenceFor(q.name)) {
    return (
      pricedWithin(q.refUsdPrice, q.refUpdatedAt, now) ??
      pricedWithin(q.refBackupUsdPrice, q.refBackupUpdatedAt, now)
    );
  }
  return pricedWithin(q.stockPrice, q.stockUpdatedAt, now);
}

/** null = „brak danych” (stale reference, multiplier, missing fields, or |premium| > 80). */
export function ipoPremiumPct(q: JupQuote, now: number): number | null {
  if (q.usdPrice == null) return null;
  if (q.multiplierChange) return null;
  const basis = premiumBasisUsd(q, now);
  if (basis == null) return null;
  const pct = (q.usdPrice / basis - 1) * 100;
  if (!Number.isFinite(pct) || Math.abs(pct) > PREMIUM_ABS_MAX) return null;
  return pct;
}

/** Jump vs a cache younger than 24h. `prevAt` is the cache timestamp. */
export function checkJump(
  prev: JupQuote | undefined,
  next: JupQuote,
  prevAt: number,
  now: number,
): "ok" | "suspect" {
  if (!prev || prev.usdPrice == null || next.usdPrice == null) return "ok";
  if (!(now - prevAt < DAY_MS)) return "ok";
  const rel = relativeMove(prev.usdPrice, next.usdPrice);
  if (rel > JUMP_PCT) return "suspect";
  return "ok";
}

/** Absolute relative move, rounded so a clean 30% or 2% is not a float hair over. */
function relativeMove(prev: number, next: number): number {
  if (prev === 0) return next === 0 ? 0 : Number.POSITIVE_INFINITY;
  return Math.round(Math.abs(next / prev - 1) * 1_000_000) / 1_000_000;
}

function jupPriceIds(): string[] {
  const ids = [
    ...activeTokens().map((token) => token.mint),
    ...Object.values(REFERENCE_MINTS).flatMap((ref) => [ref.primary, ref.backup]),
  ];
  return [...new Set(ids)];
}

export function jupPriceUrl(): string {
  const raw = process.env.NEXT_PUBLIC_JUP_PRICE_URL?.trim() || JUP_PRICE_DEFAULT;
  const base = raw.replace(/\/$/, "");
  const ids = jupPriceIds().join(",");
  if (/[?&]ids=/.test(base)) return base;
  const join = base.includes("?") ? "&" : "?";
  return `${base}${join}ids=${ids}`;
}

function defaultStorage(): JupStorage | null {
  try {
    if (typeof globalThis.localStorage === "undefined") return null;
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function sanitizeCachedQuote(name: string, mint: string, v: unknown): JupQuote {
  if (!v || typeof v !== "object" || Array.isArray(v)) return blankQuote(name, mint);
  const q = v as Partial<JupQuote>;
  const updated = q.stockUpdatedAt;
  const refUpdated = q.refUpdatedAt;
  const backupUpdated = q.refBackupUpdatedAt;
  return {
    mint: typeof q.mint === "string" && q.mint ? q.mint : mint,
    name,
    usdPrice: positive(q.usdPrice),
    stockPrice: positive(q.stockPrice),
    stockUpdatedAt:
      typeof updated === "number" && Number.isFinite(updated) ? updated : null,
    refUsdPrice: positive(q.refUsdPrice),
    refUpdatedAt:
      typeof refUpdated === "number" && Number.isFinite(refUpdated) ? refUpdated : null,
    refBackupUsdPrice: positive(q.refBackupUsdPrice),
    refBackupUpdatedAt:
      typeof backupUpdated === "number" && Number.isFinite(backupUpdated)
        ? backupUpdated
        : null,
    liquidityUsd: finiteNonNeg(q.liquidityUsd),
    multiplierChange: q.multiplierChange === true,
  };
}

export function readJupPriceCache(
  now = Date.now(),
  storage: JupStorage | null = defaultStorage(),
): CachedJup | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(JUP_CACHE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      quotes?: unknown;
      fetchedAt?: unknown;
      priceAt?: unknown;
    };
    const fetchedAt = Number(parsed.fetchedAt);
    if (!Number.isFinite(fetchedAt)) return null;
    if (now - fetchedAt > CACHE_MAX_AGE_MS) return null;
    const stored =
      parsed.quotes && typeof parsed.quotes === "object"
        ? (parsed.quotes as Record<string, unknown>)
        : {};
    const quotes: Record<string, JupQuote> = {};
    for (const token of activeTokens()) {
      quotes[token.name] = sanitizeCachedQuote(token.name, token.mint, stored[token.name]);
    }
    return { quotes, fetchedAt, priceAt: priceAtFromCache(parsed.priceAt, fetchedAt, quotes) };
  } catch {
    return null;
  }
}

function priceAtFromCache(
  raw: unknown,
  fetchedAt: number,
  quotes: Record<string, JupQuote>,
): Record<string, number> {
  const stored =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, number> = {};
  for (const name of Object.keys(quotes)) {
    const stamped = Number(stored[name]);
    out[name] = Number.isFinite(stamped) ? stamped : fetchedAt;
  }
  return out;
}

/** Drop a leftover price blob. Display never reads it back. */
function forgetStoredPrices(storage: JupStorage | null | undefined): void {
  if (!storage) return;
  const drop = (storage as { removeItem?: (key: string) => void }).removeItem;
  if (typeof drop !== "function") return;
  try {
    drop.call(storage, JUP_CACHE_KEY);
  } catch {
    /* private mode */
  }
}

async function fetchJupOnce(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${url}`);
    return await resp.json();
  } catch (e) {
    const aborted =
      (typeof DOMException !== "undefined" &&
        e instanceof DOMException &&
        e.name === "AbortError") ||
      (e instanceof Error && e.name === "AbortError");
    if (aborted) throw new Error(`timeout ${url}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live SOL/USD from Jupiter Price API v3. A missing row or a failed read is null.
 * Callers must not substitute a written price.
 */
export async function fetchSolUsd(opts?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<number | null> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? JUP_TIMEOUT_MS;
  const base = (process.env.NEXT_PUBLIC_JUP_PRICE_URL?.trim() || JUP_PRICE_DEFAULT).replace(
    /\/$/,
    "",
  );
  const root = base.split("?")[0];
  const url = `${root}?ids=${SOL_MINT}`;
  try {
    const raw = await fetchJupOnce(url, fetchImpl, timeoutMs);
    if (!raw || typeof raw !== "object") return null;
    const row = (raw as Record<string, unknown>)[SOL_MINT];
    if (!row || typeof row !== "object") return null;
    const price = (row as { usdPrice?: unknown }).usdPrice;
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
    return price;
  } catch {
    return null;
  }
}

let memoryPrices: { at: number; value: JupPrices } | null = null;

function unavailablePrices(now: number): JupPrices {
  return {
    quotes: parseJupResponse(null, now),
    fetchedAt: now,
    source: "unavailable",
    suspect: [],
    carried: [],
  };
}

/**
 * One /price/v3 request. A successful read stays in memory for 30 seconds.
 * Callers that pass `storage` always hit the network and never fill that memory.
 * A failed read is null prices. It does not return memory, localStorage, or an older quote.
 */
export async function fetchJupPrices(opts?: FetchJupOptions): Promise<JupPrices> {
  const now = opts?.now?.() ?? Date.now();
  const isolated = opts != null && Object.prototype.hasOwnProperty.call(opts, "storage");
  forgetStoredPrices(isolated ? opts?.storage : defaultStorage());
  if (
    !isolated &&
    memoryPrices &&
    memoryPrices.value.source === "live" &&
    now - memoryPrices.at <= JUP_MEMORY_MAX_AGE_MS &&
    now >= memoryPrices.at
  ) {
    return memoryPrices.value;
  }
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const timeoutMs = opts?.timeoutMs ?? JUP_TIMEOUT_MS;
  const url = jupPriceUrl();
  void opts?.sleep;
  try {
    const raw = await fetchJupOnce(url, fetchImpl, timeoutMs);
    const value: JupPrices = {
      quotes: parseJupResponse(raw, now),
      fetchedAt: now,
      source: "live",
      suspect: [],
      carried: [],
    };
    if (!isolated) memoryPrices = { at: now, value };
    return value;
  } catch {
    return unavailablePrices(now);
  }
}
