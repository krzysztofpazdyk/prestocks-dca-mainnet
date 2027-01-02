/**
 * Predca keeper client — public HTTPS (rank API /keeper proxy).
 * Status and prefs are a signed-in read for the connected wallet.
 * The session lives in module memory only. Enable, disable, and prefs
 * still use their own one-time wallet signatures.
 */

import { autoIntervalMs, type BetaFlag } from "@/lib/beta-limits";
import { type PurchaseFeeRow } from "@/lib/fee-display";
import { readTypesafeKey } from "@/lib/keys";
import {
  ensureRuntimeConfig,
  runtimeDcaApiUrl,
  runtimeKeeperUrl,
} from "@/lib/runtime-config";

const DEFAULT_KEEPER = "http://127.0.0.1:8792";

/**
 * runtime keeperUrl, else runtime API + /keeper,
 * else NEXT_PUBLIC_KEEPER_URL, else NEXT_PUBLIC_DCA_API_URL + /keeper,
 * else local default.
 */
export function keeperUrl(): string {
  const runtimeKeeper = runtimeKeeperUrl().trim().replace(/\/$/, "");
  if (runtimeKeeper) return runtimeKeeper;
  const runtimeDca = runtimeDcaApiUrl().trim().replace(/\/$/, "");
  if (runtimeDca) return `${runtimeDca}/keeper`;
  const fromEnv = (process.env.NEXT_PUBLIC_KEEPER_URL ?? "").trim().replace(/\/$/, "");
  if (fromEnv) return fromEnv;
  const dca = (process.env.NEXT_PUBLIC_DCA_API_URL ?? "").trim().replace(/\/$/, "");
  if (dca) return `${dca}/keeper`;
  return DEFAULT_KEEPER;
}

export type KeeperMode = "live" | "dry-run";

export type KeeperRunResult = {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  signature?: string;
  names?: string[];
  amountUsd?: number;
  error?: string;
  nextAt?: string | number;
  /** Keeper/on-chain schedule aliases used by older status payloads. */
  next_buy_at?: string | number;
  lastRunTs?: string | number;
  last_run_ts?: string | number;
  lastBuy?: string | number;
  last_buy?: string | number;
  interval?: string | number;
  intervalSec?: string | number;
  interval_sec?: string | number;
  enabled?: boolean;
  owner?: string;
  phase?: string;
  source?: "daemon" | "file" | string;
  daemon?: boolean;
  /** live = real execute_buy; dry-run = no txs (must match daemon gate). */
  mode?: KeeperMode | string;
  detail?: string;
  /** Client gave up waiting. The daemon may still finish /enable. */
  pending?: boolean;
  /** Last purchase fee in USD from the signed-in status read. */
  feeUsd?: number;
  /** True only when the signed-in status says the purchase fee is on. */
  feeEnabled?: boolean;
  /** USDC the vault still needs for this purchase, including the fee. */
  need?: number;
  /** Recent purchases: run index and the fee actually charged. Max 52. */
  fees?: PurchaseFeeRow[];
  /** Ranking prefs from the signed-in status read. Never includes a Jev key. */
  prefs?: KeeperPrefsPayload;
  /** True when the keeper has a Jev key stored. The key itself is never returned. */
  hasJevKey?: boolean;
  /**
   * Allow-listed defer reason from the signed-in status.
   * `user_not_migrated` and `owner_ata_missing` only. Anything else is dropped.
   */
  deferReason?: "user_not_migrated" | "owner_ata_missing";
  /** Stored fee-terms version from the signed statement. `v2` or null. */
  feeTermsVersion?: "v2" | null;
  /** Auto-buy is on and the stored terms are not v2. One signature can record them. */
  feeConsentRequired?: boolean;
  /** Last automatic attempt. Optional. Bad fields are dropped. */
  lastPass?: LastPass | null;
  /** Price-limit alerts. Mint to the rejected attempt. Empty when the keeper cleared them. */
  priceLimits?: Record<string, PriceLimitEntry>;
};

export type PriceLimitEntry = {
  attemptPriceE9: string;
  refPriceE9: string;
  ts: number;
};

export type LastPassLeg = {
  mint: string;
  status: "bought" | "skipped";
  reason: string | null;
  signature: string | null;
  /** µUSDC as a digit string. Zero and junk become null. */
  rentUsdc: string | null;
};

export type LastPass = {
  ts: number | null;
  outcome: "complete" | "partial" | "none" | null;
  bought: number | null;
  legs: LastPassLeg[];
};

export type KeeperPrefsPayload = {
  exclusions?: string[];
  deadlines_unimportant?: boolean;
  premiums_matter?: boolean;
  premiums_especially_near_ipo?: boolean;
  buy_despite_ipo?: boolean;
};

export type KeeperSignFn = (message: Uint8Array) => Promise<Uint8Array>;

const SIWS_TTL_S = 300;
/** Exact second statement line. Any other `fees:` value does not record v2. */
export const FEE_TERMS_V2_LINE = "fees:v2 0.1% + network cost";

/**
 * One confirmation when auto-buy is already on and v2 consent is still missing.
 * Disable and withdraw stay available; this flag does not gate them.
 */
export function showFeeConsentPrompt(enabled: boolean, feeConsentRequired: boolean): boolean {
  return enabled === true && feeConsentRequired === true;
}
const NONCE_ERROR =
  "Could not fetch a one-time sign-in nonce. Nothing was signed.";

export class KeeperNonceError extends Error {
  constructor(message = NONCE_ERROR) {
    super(message);
    this.name = "KeeperNonceError";
  }
}

function bytesToBase58(bytes: Uint8Array): string {
  const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < zeros; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += ALPH[digits[i]];
  return out;
}

/** UTC ISO-8601 with a `Z` suffix and no milliseconds. */
export function siwsTimestamp(ms: number): string {
  const wholeSeconds = Math.floor(ms / 1000) * 1000;
  return new Date(wholeSeconds).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * SIWS text joined by `\n`, matching backend `parse_siws_message`.
 * Domain is lower-case and has no port. Expiration is Issued At + 300s.
 */
export function buildSiwsKeeperMessage(input: {
  domain: string;
  address: string;
  action: string;
  nonce: string;
  nowMs?: number;
  /**
   * Second statement line. `enable` always sets this. `run` sets it only
   * when that call turns auto-buy on.
   */
  feeTerms?: boolean;
}): string {
  const domain = input.domain.trim().toLowerCase();
  const issuedMs = input.nowMs ?? Date.now();
  const issuedAt = siwsTimestamp(issuedMs);
  const expiration = siwsTimestamp(issuedMs + SIWS_TTL_S * 1000);
  const statement = [`action:${input.action}`];
  // `enable` always carries the v2 fee line. `run` carries it only when that
  // call turns auto-buy on (`feeTerms`). Any other action stays a single line.
  if (input.action === "enable" || input.feeTerms === true) statement.push(FEE_TERMS_V2_LINE);
  return [
    `${domain} wants you to sign in with your Solana account:`,
    input.address,
    "",
    ...statement,
    "",
    `URI: https://${domain}`,
    "Version: 1",
    "Chain ID: mainnet",
    `Nonce: ${input.nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expiration}`,
  ].join("\n");
}

function readNonceBody(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as { ok?: unknown; nonce?: unknown };
  if (record.ok === false) return null;
  if (typeof record.nonce !== "string") return null;
  const nonce = record.nonce.trim();
  if (!nonce || /\s/.test(nonce)) return null;
  return nonce;
}

/**
 * One fresh nonce. Never cached and never retried.
 * A failure throws KeeperNonceError and does not fall back to the old text.
 */
export async function fetchKeeperNonce(owner: string): Promise<string> {
  await ensureRuntimeConfig();
  const url = `${keeperUrl()}/nonce?owner=${encodeURIComponent(owner.trim())}`;
  let resp: Response;
  try {
    resp = await fetch(url, { method: "GET", cache: "no-store" });
  } catch {
    throw new KeeperNonceError();
  }
  if (!resp.ok) throw new KeeperNonceError();
  try {
    const nonce = readNonceBody(await resp.json());
    if (!nonce) throw new KeeperNonceError();
    return nonce;
  } catch (err) {
    if (err instanceof KeeperNonceError) throw err;
    throw new KeeperNonceError();
  }
}

function siwsDomain(): string {
  const host = window.location.hostname.toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw new KeeperNonceError(
      "Could not build the sign-in message for this site. Nothing was signed.",
    );
  }
  return host;
}

export async function signKeeperAuth(
  signMessage: KeeperSignFn,
  action: string,
  owner: string,
  opts?: { feeTerms?: boolean },
): Promise<{ wallet: string; message: string; signature: string; owner: string }> {
  const nonce = await fetchKeeperNonce(owner);
  const message = buildSiwsKeeperMessage({
    domain: siwsDomain(),
    address: owner,
    action,
    nonce,
    feeTerms: action === "enable" || opts?.feeTerms === true,
  });
  const sig = await signMessage(new TextEncoder().encode(message));
  return {
    wallet: owner,
    owner,
    message,
    signature: bytesToBase58(sig),
  };
}

function nonceFailure(err: unknown): { ok: false; error: string } | null {
  if (err instanceof KeeperNonceError) return { ok: false, error: err.message };
  return null;
}

/**
 * Older builds kept a bearer token under this prefix (localStorage, then
 * sessionStorage). The read session is memory-only. Delete leftover keys.
 * Never read or log the values.
 */
export const KEEPER_SESSION_PREFIX = "noir3.predca.keeper.session.";

type KeeperReadSession = {
  owner: string;
  token: string;
  /** Unix seconds. */
  expiresAt: number;
};

export type KeeperSessionSnapshot = {
  owner: string | null;
  loggedIn: boolean;
};

const LOGGED_OUT: KeeperSessionSnapshot = { owner: null, loggedIn: false };

let readSession: KeeperReadSession | null = null;
/** Bumped whenever the in-memory session is cleared. Late responses compare it. */
let sessionGeneration = 0;
const sessionListeners = new Set<() => void>();
let sessionSnapshot: KeeperSessionSnapshot = LOGGED_OUT;
const loginInflight = new Map<string, Promise<KeeperRunResult>>();

function purgeStoragePrefix(storage: Storage | undefined): void {
  if (!storage) return;
  try {
    const prefix = KEEPER_SESSION_PREFIX;
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) storage.removeItem(k);
    }
  } catch {
    /* private mode */
  }
}

/** Drop leftover keeper session tokens. Does not read or log them. */
export function purgeStoredKeeperSessions(): void {
  if (typeof localStorage !== "undefined") purgeStoragePrefix(localStorage);
  if (typeof sessionStorage !== "undefined") purgeStoragePrefix(sessionStorage);
}

purgeStoredKeeperSessions();

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function recomputeSessionSnapshot(): KeeperSessionSnapshot {
  if (!readSession || readSession.expiresAt <= nowSeconds()) return LOGGED_OUT;
  if (sessionSnapshot.loggedIn && sessionSnapshot.owner === readSession.owner) {
    return sessionSnapshot;
  }
  return { owner: readSession.owner, loggedIn: true };
}

function publishSession(): void {
  const next = recomputeSessionSnapshot();
  if (next === sessionSnapshot) return;
  sessionSnapshot = next;
  for (const listener of sessionListeners) listener();
}

/** `useSyncExternalStore` subscription. Fires when a read session is saved or cleared. */
export function subscribeKeeperSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getKeeperSessionSnapshot(): KeeperSessionSnapshot {
  const next = recomputeSessionSnapshot();
  if (next !== sessionSnapshot) sessionSnapshot = next;
  return sessionSnapshot;
}

export function getKeeperSessionServerSnapshot(): KeeperSessionSnapshot {
  return LOGGED_OUT;
}

/** True when this exact owner has an unexpired in-memory read session. */
export function hasKeeperReadSession(owner: string): boolean {
  const key = owner.trim();
  if (!key || !readSession || readSession.owner !== key) return false;
  if (readSession.expiresAt <= nowSeconds()) {
    readSession = null;
    sessionGeneration += 1;
    publishSession();
    return false;
  }
  return true;
}

function dropSession(owner: string, token: string): void {
  if (!readSession || readSession.owner !== owner || readSession.token !== token) return;
  readSession = null;
  sessionGeneration += 1;
  publishSession();
}

/**
 * Wallet change and disconnect call this. No argument clears every session.
 * An owner argument clears the session only when it belongs to that wallet.
 * The generation counter moves whenever a session is cleared so a late login
 * or status response cannot be saved afterwards.
 */
export function clearStatusAuthCache(owner?: string): void {
  purgeStoredKeeperSessions();
  if (owner !== undefined) {
    const key = owner.trim();
    if (readSession && readSession.owner === key) {
      readSession = null;
      sessionGeneration += 1;
      publishSession();
      return;
    }
    if (loginInflight.has(key)) sessionGeneration += 1;
    return;
  }
  readSession = null;
  sessionGeneration += 1;
  publishSession();
}

/** Abort from our timeout, not a daemon answer. */
export function isKeeperTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? (err as { name?: unknown }).name : "";
  return name === "AbortError" || name === "TimeoutError";
}

export type KeeperTransport = {
  ok: boolean;
  status: number;
  data: KeeperRunResult | null;
  timedOut: boolean;
};

const ENABLE_PROXY_PENDING_STATUS = new Set([408, 502, 504, 524]);
const ENABLE_PROXY_TIMEOUT_RE = /timeout|unreachable/i;
const ENABLE_UNKNOWN_ERROR_RE =
  /not confirmed|TransactionExpiredTimeout|unknown if it succeeded/i;

function transportSaysUnknownEnable(data: KeeperRunResult): boolean {
  if (data.pending === true) return true;
  if (typeof data.signature === "string" && data.signature.length > 0) return true;
  if (data.reason === "confirming" || data.reason === "recent_run") return true;
  return ENABLE_UNKNOWN_ERROR_RE.test(data.error ?? "");
}

/**
 * No HTTP body and a timeout or status 0 means the daemon may still be
 * inside /enable. A confirm timeout, recent run, or proxy 502/504/524 is the
 * same: pending, not a failed buy. 401/403 stay hard errors.
 */
export function enableResultFromTransport(r: KeeperTransport): KeeperRunResult {
  if (r.status === 401 || r.status === 403) {
    return {
      ok: false,
      error: r.data?.error || r.data?.detail || "signature_rejected",
    };
  }
  if (ENABLE_PROXY_PENDING_STATUS.has(r.status)) {
    return { ok: false, pending: true, error: "enable_timeout" };
  }
  const data = r.data;
  if (data && data.ok !== true) {
    const blob = `${data.error ?? ""} ${data.detail ?? ""}`;
    if (ENABLE_PROXY_TIMEOUT_RE.test(blob)) {
      return {
        ...data,
        ok: false,
        pending: true,
        error: data.error || data.detail || "enable_timeout",
      };
    }
    if (data.ok === false && transportSaysUnknownEnable(data)) {
      return {
        ...data,
        ok: false,
        pending: true,
        error: data.error || "enable_timeout",
      };
    }
  }
  if (!data) {
    if (r.timedOut || r.status === 0) {
      return { ok: false, pending: true, error: "enable_timeout" };
    }
    return { ok: false, error: `http_${r.status}` };
  }
  if (!r.ok) {
    return {
      ok: false,
      error: data.error || data.detail || `http_${r.status}`,
    };
  }
  return data;
}

async function keeperFetch(
  path: string,
  init?: RequestInit,
  timeoutMs = 90000,
): Promise<KeeperTransport> {
  await ensureRuntimeConfig();
  const ctrl = new AbortController();
  const t = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${keeperUrl()}${path}`, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
      },
      signal: ctrl.signal,
    });
    let data: KeeperRunResult | null = null;
    try {
      data = (await resp.json()) as KeeperRunResult;
    } catch {
      data = null;
    }
    if (!resp.ok && data && !data.error) {
      const detail =
        typeof (data as { detail?: unknown }).detail === "string"
          ? String((data as { detail: string }).detail)
          : undefined;
      data = {
        ...data,
        ok: false,
        error: detail || data.error || `http_${resp.status}`,
      };
    }
    return { ok: resp.ok, status: resp.status, data, timedOut: false };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      timedOut: isKeeperTimeoutError(err),
    };
  } finally {
    window.clearTimeout(t);
  }
}

function parseKeeperMode(raw: unknown): KeeperMode | null {
  if (raw === "live" || raw === "dry-run") return raw;
  return null;
}

/** Public keeper /health — ok + trade mode (same flag as buy path). */
export async function keeperHealthInfo(): Promise<{
  ok: boolean;
  mode: KeeperMode | null;
}> {
  const r = await keeperFetch("/health", { method: "GET" }, 5000);
  if (!r.ok) return { ok: false, mode: null };
  const mode = parseKeeperMode(r.data?.mode) ?? "live";
  return { ok: true, mode };
}

export async function keeperHealth(): Promise<boolean> {
  const info = await keeperHealthInfo();
  return info.ok;
}

export async function keeperRegister(
  owner: string,
  signMessage: KeeperSignFn,
): Promise<boolean> {
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "register", owner);
  } catch (err) {
    const failed = nonceFailure(err);
    if (failed) return false;
    throw err;
  }
  const r = await keeperFetch(
    "/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(auth),
    },
    15000,
  );
  return r.ok;
}

export async function keeperRun(
  force: boolean,
  owner: string,
  signMessage: KeeperSignFn,
  opts?: { enablesAuto?: boolean },
): Promise<KeeperRunResult> {
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "run", owner, {
      feeTerms: opts?.enablesAuto === true,
    });
  } catch (err) {
    const failed = nonceFailure(err);
    if (failed) return failed;
    throw err;
  }
  const r = await keeperFetch(
    "/run",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...auth, force }),
    },
    120000,
  );
  if (!r.data) return { ok: false, error: "keeper_unreachable" };
  return r.data;
}

/** Top-level POST field. Omitted when the settings field is empty. Never a URL. */
function typesafeKeyJson(): { typesafe_key: string } | Record<string, never> {
  const key = readTypesafeKey();
  if (!key) return {};
  return { typesafe_key: key };
}

export async function keeperEnable(
  owner: string,
  force = true,
  signMessage?: KeeperSignFn,
  prefs?: KeeperPrefsPayload,
): Promise<KeeperRunResult> {
  if (!signMessage) {
    return { ok: false, error: "wallet_signature_required" };
  }
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "enable", owner);
  } catch (e) {
    const failed = nonceFailure(e);
    if (failed) return failed;
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `sign_rejected: ${msg}` };
  }
  // Client timeout stays 120s. Proxy /enable is longer: 5s rank, then the
  // buy, then about 90s waiting for confirmation. When this call ends first,
  // a 408/502/504/524, a client timeout, or a "timeout|unreachable" body is
  // pending (enableResultFromTransport) and the UI polls status instead of
  // turning the switch off.
  const r = await keeperFetch(
    "/enable",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...auth,
        force,
        ...(prefs ? { prefs } : {}),
        ...typesafeKeyJson(),
      }),
    },
    120000,
  );
  return withStatusRefresh(owner, enableResultFromTransport(r));
}

export async function keeperDisable(
  owner: string,
  signMessage?: KeeperSignFn,
): Promise<KeeperRunResult> {
  if (!signMessage) {
    return { ok: false, error: "wallet_signature_required" };
  }
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "disable", owner);
  } catch (e) {
    const failed = nonceFailure(e);
    if (failed) return failed;
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `sign_rejected: ${msg}` };
  }
  const r = await keeperFetch(
    "/disable",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(auth),
    },
    15000,
  );
  if (!r.data) {
    return {
      ok: false,
      error: r.status === 0 ? "keeper_unreachable" : `http_${r.status}`,
    };
  }
  if (!r.ok || r.status === 401 || r.status === 403 || r.data.ok === false) {
    return {
      ok: false,
      error:
        r.data.error ||
        r.data.detail ||
        (r.status === 401 || r.status === 403
          ? "signature_rejected"
          : `http_${r.status}`),
    };
  }
  return withStatusRefresh(owner, { ...r.data, ok: true });
}

/**
 * Timestamps on a keeper status payload.
 */
function timestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const numeric = Number(value.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function intervalMs(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  // Keeper intervals are normally seconds; accept milliseconds for API variants.
  return seconds < 1e10 ? seconds * 1000 : seconds;
}

/**
 * Resolve the next purchase from keeper status, tolerating current and legacy
 * snake_case payloads, then fall back to the on-chain RunRecord timestamp.
 */
export function keeperNextBuyAtMs(
  status: KeeperRunResult,
  fallbackLastBuyTs?: number | null,
  beta?: BetaFlag,
): number | null {
  // When the caller passes a mode, the anchor is lastRunTs plus the program
  // interval. Keeper nextAt and runOpenTs are not used.
  if (beta !== undefined) {
    const lastRun = [status.lastRunTs, status.last_run_ts]
      .map(timestampMs)
      .find((value): value is number => value != null);
    if (lastRun == null) return null;
    return lastRun + autoIntervalMs(beta);
  }

  const direct = [status.nextAt, status.next_buy_at]
    .map(timestampMs)
    .find((value): value is number => value != null);
  if (direct != null) return direct;

  const lastBuy = [
    status.lastRunTs,
    status.last_run_ts,
    status.lastBuy,
    status.last_buy,
  ]
    .map(timestampMs)
    .find((value): value is number => value != null)
    ?? timestampMs(fallbackLastBuyTs);
  if (lastBuy == null) return null;

  const interval = [status.intervalSec, status.interval_sec, status.interval]
    .map(intervalMs)
    .find((value): value is number => value != null);
  // Weekly schedule fallback when status omits an interval. Not a purchase-run window.
  return lastBuy + (interval ?? autoIntervalMs(false));
}

const TRANSITIONAL_PUBLIC_PHASES = new Set([
  "enabling",
  "buying",
  "checking",
  "ranking",
  "confirming",
  "pending",
  "deferred",
]);

/** enabled:false with no settled phase must not be treated as Off. */
function publicReadIsTransitional(st: {
  enabled?: boolean;
  phase?: string | null;
}): boolean {
  if (typeof st.enabled !== "boolean") return true;
  if (st.enabled === true) return false;
  const phase = typeof st.phase === "string" ? st.phase.trim() : "";
  if (!phase) return true;
  return TRANSITIONAL_PUBLIC_PHASES.has(phase);
}

/**
 * After a successful enable, disable, or prefs push, re-read signed-in status.
 * A failed or missing read keeps the action body. A transitional enabled:false
 * does not replace the action's on/off bit. Purchase fields stay on the action result.
 */
async function withStatusRefresh(
  owner: string,
  action: KeeperRunResult,
): Promise<KeeperRunResult> {
  if (!action.ok || action.pending) return action;
  const fresh = await keeperStatus(owner);
  if (!fresh.ok) return action;
  const transitional = publicReadIsTransitional(fresh);
  return {
    ...action,
    owner: fresh.owner ?? action.owner,
    mode: fresh.mode ?? action.mode,
    nextAt: fresh.nextAt ?? action.nextAt,
    next_buy_at: fresh.next_buy_at ?? action.next_buy_at,
    lastRunTs: fresh.lastRunTs ?? action.lastRunTs,
    last_run_ts: fresh.last_run_ts ?? action.last_run_ts,
    prefs: fresh.prefs ?? action.prefs,
    hasJevKey:
      typeof fresh.hasJevKey === "boolean" ? fresh.hasJevKey : action.hasJevKey,
    phase: transitional ? (action.phase ?? fresh.phase) : (fresh.phase ?? action.phase),
    enabled: transitional
      ? action.enabled
      : typeof fresh.enabled === "boolean"
        ? fresh.enabled
        : action.enabled,
    signature: action.signature || fresh.signature,
    lastPass: fresh.lastPass ?? action.lastPass,
    feeTermsVersion:
      fresh.feeTermsVersion !== undefined ? fresh.feeTermsVersion : action.feeTermsVersion,
    feeConsentRequired:
      typeof fresh.feeConsentRequired === "boolean"
        ? fresh.feeConsentRequired
        : action.feeConsentRequired,
  };
}

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;
const REASON_RE = /^[a-z0-9_]{1,40}$/;

function parseLastPassTs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e12) return Math.trunc(value);
    if (value > 1e9) return Math.trunc(value * 1000);
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) return parseLastPassTs(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseRentUsdc(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[0-9]+$/.test(value.trim())) {
    const digits = value.trim().replace(/^0+/, "");
    return digits.length > 0 ? digits : null;
  }
  return null;
}

function parseLastPassLeg(raw: unknown): LastPassLeg | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const mint = typeof src.mint === "string" ? src.mint.trim() : "";
  if (!BASE58_RE.test(mint) || mint.length < 32 || mint.length > 44) return null;
  const statusRaw = typeof src.status === "string" ? src.status.trim().toLowerCase() : "";
  if (statusRaw !== "bought" && statusRaw !== "skipped") return null;
  const reasonRaw = typeof src.reason === "string" ? src.reason.trim().toLowerCase() : "";
  const reason = REASON_RE.test(reasonRaw) ? reasonRaw : null;
  const sigRaw = typeof src.signature === "string" ? src.signature.trim() : "";
  const signature =
    statusRaw === "bought" && BASE58_RE.test(sigRaw) && sigRaw.length >= 32 && sigRaw.length <= 88
      ? sigRaw
      : null;
  return {
    mint,
    status: statusRaw,
    reason,
    signature,
    rentUsdc: parseRentUsdc(src.rentUsdc ?? src.rent_usdc),
  };
}

/** Signed-in lastPass. Missing or unusable payloads become null. Unknown text is dropped. */
export function parseLastPass(raw: unknown): LastPass | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const outcomeRaw = typeof src.outcome === "string" ? src.outcome.trim().toLowerCase() : "";
  const outcome =
    outcomeRaw === "complete" || outcomeRaw === "partial" || outcomeRaw === "none" ? outcomeRaw : null;
  let bought: number | null = null;
  if (typeof src.bought === "number" && Number.isInteger(src.bought) && src.bought >= 0 && src.bought <= 3) {
    bought = src.bought;
  } else if (typeof src.bought === "string" && /^[0-3]$/.test(src.bought.trim())) {
    bought = Number(src.bought.trim());
  }
  const ts = parseLastPassTs(src.ts);
  const legs: LastPassLeg[] = [];
  if (Array.isArray(src.legs)) {
    for (const item of src.legs) {
      const leg = parseLastPassLeg(item);
      if (leg) legs.push(leg);
    }
  }
  if (outcome == null && ts == null && bought == null && legs.length === 0) return null;
  return { ts, outcome, bought, legs };
}

const PUBLIC_TEXT_FIELDS = [
  "signature",
  "nextAt",
  "next_buy_at",
  "lastRunTs",
  "last_run_ts",
  "lastBuy",
  "last_buy",
  "interval",
  "intervalSec",
  "interval_sec",
  "owner",
  "phase",
  "mode",
  "reason",
] as const;

/** Drop URLs and key/token query fragments. Keeper errors can echo an RPC URL. */
function publicErrorText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const stripped = value
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/(?:api-key|token|key)=[^\s&#]*/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return stripped.length > 0 ? stripped : undefined;
}

function pickPublicPrefs(raw: unknown): KeeperPrefsPayload | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const prefs: KeeperPrefsPayload = {};
  if (Array.isArray(src.exclusions)) {
    prefs.exclusions = src.exclusions.filter(
      (item): item is string => typeof item === "string",
    );
  }
  for (const key of [
    "deadlines_unimportant",
    "premiums_matter",
    "premiums_especially_near_ipo",
    "buy_despite_ipo",
  ] as const) {
    if (typeof src[key] === "boolean") prefs[key] = src[key];
  }
  return prefs;
}

/** Last 52 runs. Index, fee, and account generation when the status sent one. */
function pickPublicFees(raw: unknown): PurchaseFeeRow[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PurchaseFeeRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const runIndex = row.runIndex;
    const feeUsd = row.feeUsd;
    if (typeof runIndex !== "number" || typeof feeUsd !== "number") continue;
    if (!Number.isFinite(runIndex) || !Number.isFinite(feeUsd)) continue;
    const next: PurchaseFeeRow = { runIndex, feeUsd };
    const generation = row.generation;
    if (typeof generation === "number" && Number.isInteger(generation) && generation >= 0) {
      next.generation = generation;
    }
    out.push(next);
  }
  if (out.length === 0) return undefined;
  return out.length > 52 ? out.slice(-52) : out;
}

/**
 * Copy only the display status fields. A Jev key, RPC URL, port, session
 * token, or other extra field from a careless payload never lands in state.
 */
function pickPublicStatus(data: KeeperRunResult): KeeperRunResult {
  const src = data as KeeperRunResult & Record<string, unknown>;
  const out: KeeperRunResult = {
    ok: data.ok !== false,
    source:
      typeof data.source === "string" && data.source.trim() ? data.source : "daemon",
  };
  for (const key of ["skipped", "enabled", "daemon", "pending"] as const) {
    if (typeof src[key] === "boolean") out[key] = src[key];
  }
  if (typeof src.hasJevKey === "boolean") out.hasJevKey = src.hasJevKey;
  if (typeof src.amountUsd === "number" && Number.isFinite(src.amountUsd)) {
    out.amountUsd = src.amountUsd;
  }
  if (Array.isArray(src.names)) {
    out.names = src.names.filter((item): item is string => typeof item === "string");
  }
  for (const key of PUBLIC_TEXT_FIELDS) {
    const value = src[key];
    if (typeof value === "string" || typeof value === "number") {
      (out as Record<string, unknown>)[key] = value;
    }
  }
  if (typeof src.feeUsd === "number" && Number.isFinite(src.feeUsd)) {
    out.feeUsd = src.feeUsd;
  }
  if (typeof src.feeEnabled === "boolean") out.feeEnabled = src.feeEnabled;
  if (typeof src.need === "number" && Number.isFinite(src.need)) out.need = src.need;
  const fees = pickPublicFees(src.fees);
  if (fees) out.fees = fees;
  const error = publicErrorText(src.error);
  if (error) out.error = error;
  const detail = publicErrorText(src.detail);
  if (detail) out.detail = detail;
  const prefs = pickPublicPrefs(src.prefs);
  if (prefs) out.prefs = prefs;
  const deferRaw = src.deferReason ?? src.defer_reason;
  if (deferRaw === "user_not_migrated" || deferRaw === "owner_ata_missing") {
    out.deferReason = deferRaw;
  }
  const termsRaw = Object.prototype.hasOwnProperty.call(src, "feeTermsVersion")
    ? src.feeTermsVersion
    : src.fee_terms_version;
  if (termsRaw === "v2") out.feeTermsVersion = "v2";
  else if (termsRaw === null) out.feeTermsVersion = null;
  const consentRaw = Object.prototype.hasOwnProperty.call(src, "feeConsentRequired")
    ? src.feeConsentRequired
    : src.fee_consent_required;
  if (typeof consentRaw === "boolean") out.feeConsentRequired = consentRaw;
  const lastPass = parseLastPass(src.lastPass ?? src.last_pass);
  if (lastPass) out.lastPass = lastPass;
  if ("priceLimits" in src || "price_limits" in src) {
    out.priceLimits = parsePriceLimits(src.priceLimits ?? src.price_limits);
  }
  return out;
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Display numbers only. Junk mints and non-digit prices are dropped. */
export function parsePriceLimits(raw: unknown): Record<string, PriceLimitEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, PriceLimitEntry> = {};
  for (const [mint, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!MINT_RE.test(mint) || !value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const attempt = row.attemptPriceE9;
    const ref = row.refPriceE9;
    const ts = row.ts;
    if (typeof attempt !== "string" || !/^\d+$/.test(attempt)) continue;
    if (typeof ref !== "string" || !/^\d+$/.test(ref)) continue;
    if (typeof ts !== "number" || !Number.isInteger(ts) || ts < 0) continue;
    out[mint] = { attemptPriceE9: attempt, refPriceE9: ref, ts };
  }
  return out;
}

function statusUnknown(r: KeeperTransport): KeeperRunResult | null {
  if (r.status === 404) return { ok: false, error: "public_status_unavailable" };
  if (r.timedOut || r.status === 0 || r.status >= 500 || !r.data) {
    return { ok: false, error: "keeper_unreachable" };
  }
  return null;
}

function statusHttpError(r: KeeperTransport): KeeperRunResult {
  return {
    ok: false,
    error:
      publicErrorText(r.data?.error) ||
      publicErrorText(r.data?.detail) ||
      `http_${r.status}`,
  };
}

function bodyOwner(data: KeeperRunResult): string {
  return typeof data.owner === "string" ? data.owner.trim() : "";
}

function readSessionToken(data: KeeperRunResult): { token: string; expiresAt: number } | null {
  const src = data as KeeperRunResult & {
    sessionToken?: unknown;
    sessionExpiresAt?: unknown;
  };
  const token = typeof src.sessionToken === "string" ? src.sessionToken.trim() : "";
  const expiresAt = src.sessionExpiresAt;
  if (!token || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  return { token, expiresAt };
}

/**
 * One wallet prompt for `action:status`, then `POST /status`.
 * Concurrent calls for the same wallet share that prompt.
 * The session is kept only after success, and only if this wallet is still current.
 */
export function keeperLoginStatus(
  owner: string,
  signMessage: KeeperSignFn,
): Promise<KeeperRunResult> {
  const key = owner.trim();
  if (!key) return Promise.resolve({ ok: false, error: "wallet_required" });
  const pending = loginInflight.get(key);
  if (pending) return pending;
  const job = loginStatusOnce(key, signMessage).finally(() => {
    if (loginInflight.get(key) === job) loginInflight.delete(key);
  });
  loginInflight.set(key, job);
  return job;
}

async function loginStatusOnce(
  owner: string,
  signMessage: KeeperSignFn,
): Promise<KeeperRunResult> {
  const generation = sessionGeneration;
  purgeStoredKeeperSessions();
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "status", owner);
  } catch (err) {
    const failed = nonceFailure(err);
    if (failed) return { ok: false, error: failed.error };
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `sign_rejected: ${msg}` };
  }
  if (generation !== sessionGeneration) return { ok: false, error: "session_required" };
  const r = await keeperFetch(
    "/status",
    {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(auth),
    },
    8000,
  );
  if (generation !== sessionGeneration) return { ok: false, error: "session_required" };
  if (r.status === 401 || r.status === 403) {
    return { ok: false, error: "signature_rejected" };
  }
  const unknown = statusUnknown(r);
  if (unknown) return unknown;
  if (!r.ok || !r.data || r.data.ok === false) {
    return r.data ? statusHttpError(r) : { ok: false, error: "session_required" };
  }
  const ownerOnBody = bodyOwner(r.data);
  if (ownerOnBody && ownerOnBody !== owner) return { ok: false };
  const session = readSessionToken(r.data);
  if (!session || session.expiresAt <= nowSeconds()) {
    return { ok: false, error: "session_required" };
  }
  if (generation !== sessionGeneration) return { ok: false, error: "session_required" };
  if (readSession && readSession.owner !== owner) return { ok: false, error: "session_required" };
  readSession = { owner, token: session.token, expiresAt: session.expiresAt };
  publishSession();
  return pickPublicStatus(r.data);
}

/**
 * Silent per-owner status. Does not sign and does not open the wallet.
 * No session sends no request. Network errors, timeouts, 404, and 5xx stay
 * unknown and are never auto-buy Off.
 */
export async function keeperStatus(owner?: string): Promise<KeeperRunResult> {
  purgeStoredKeeperSessions();
  const key = owner?.trim() ?? "";
  if (!key) return { ok: false, error: "wallet_required" };
  if (!readSession || readSession.owner !== key || readSession.expiresAt <= nowSeconds()) {
    if (readSession && readSession.owner === key && readSession.expiresAt <= nowSeconds()) {
      readSession = null;
      sessionGeneration += 1;
      publishSession();
    }
    return { ok: false, error: "session_required" };
  }
  const generation = sessionGeneration;
  const token = readSession.token;
  const r = await keeperFetch(
    `/status?owner=${encodeURIComponent(key)}`,
    {
      method: "GET",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    },
    8000,
  );
  if (
    generation !== sessionGeneration ||
    !readSession ||
    readSession.owner !== key ||
    readSession.token !== token
  ) {
    return { ok: false, error: "session_required" };
  }
  if (r.status === 401) {
    dropSession(key, token);
    return { ok: false, error: "session_required" };
  }
  if (r.status === 403) {
    dropSession(key, token);
    return { ok: false };
  }
  const unknown = statusUnknown(r);
  if (unknown) return unknown;
  if (!r.ok || !r.data) return statusHttpError(r);
  const ownerOnBody = bodyOwner(r.data);
  if (ownerOnBody && ownerOnBody !== key) return { ok: false };
  const refreshed = readSessionToken(r.data);
  if (
    refreshed &&
    generation === sessionGeneration &&
    readSession &&
    readSession.owner === key &&
    readSession.token === token
  ) {
    readSession = { owner: key, token, expiresAt: refreshed.expiresAt };
    publishSession();
  }
  return pickPublicStatus(r.data);
}

/** Push Settings prefs — one wallet signature (action:prefs). */
export async function keeperPushPrefs(
  prefs: KeeperPrefsPayload,
  owner?: string,
  signMessage?: KeeperSignFn,
): Promise<{ ok: boolean; prefs?: KeeperPrefsPayload; hasJevKey?: boolean; error?: string }> {
  if (!owner || !signMessage) {
    return { ok: false, error: "wallet_signature_required" };
  }
  let auth;
  try {
    auth = await signKeeperAuth(signMessage, "prefs", owner);
  } catch (e) {
    const failed = nonceFailure(e);
    if (failed) return failed;
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `sign_rejected: ${msg}` };
  }
  const r = await keeperFetch(
    "/prefs",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...auth, prefs, ...typesafeKeyJson() }),
    },
    15000,
  );
  if (!r.ok || !r.data) {
    const detail =
      (r.data && (r.data.error || r.data.detail)) ||
      (r.status === 0 ? "keeper_unreachable" : undefined);
    return {
      ok: false,
      error:
        detail ||
        (r.status === 401 || r.status === 403
          ? "signature_rejected"
          : `http_${r.status || 0}`),
    };
  }
  const refreshed = await withStatusRefresh(owner, { ...r.data, ok: true });
  return {
    ok: true,
    prefs: refreshed.prefs ?? r.data.prefs,
    hasJevKey: refreshed.hasJevKey,
  };
}

/** Prefs from the signed-in status read. No signature and no request without a session. */
export async function keeperGetPrefs(
  owner?: string,
): Promise<{
  ok: boolean;
  prefs?: KeeperPrefsPayload;
  hasJevKey?: boolean;
  error?: string;
}> {
  const st = await keeperStatus(owner);
  if (!st.ok) {
    return { ok: false, error: st.error };
  }
  return { ok: true, prefs: st.prefs, hasJevKey: st.hasJevKey };
}

export function getKeeperBaseUrl(): string {
  return keeperUrl();
}
