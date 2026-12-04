/**
 * One-transaction withdraw: ATA idempotent, withdraw_usdc, optional close_user.
 * Amounts and rent come from a live RPC read. This path talks only to RPC
 * and the wallet.
 */

import { BN, type Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import {
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { LEGACY_TX_PACKET_BYTES, legacyPacketBytes, transactionFromInstructions } from "@/lib/buy-ata";
import {
  batchesOf,
  closePriceRefInstruction,
  withRemainingAccounts,
} from "@/lib/price-ref";
import { translate } from "@/lib/i18n";
import type { Locale } from "@/lib/locale-store";
import { formatGrouped } from "@/lib/number-format";
import {
  isMissingAccountError,
  ownerUsdcAta,
  vaultPda,
} from "@/lib/predca";
import { SPL_ATA_SPACE } from "@/lib/rent-quote";
import type { Predca } from "@/types/predca";

/**
 * Classic signature fee when getFeeForMessage is missing, throws, or
 * returns null. The cluster quote is the source of truth whenever it
 * returns a number.
 */
export const FALLBACK_SIGNATURE_FEE_LAMPORTS = 5000;

export type WithdrawSnapshot = {
  vaultRaw: bigint;
  ownerUsdcAtaExists: boolean;
  solLamports: number;
  ataRentLamports: number;
  systemRentLamports: number;
  feeLamports: number;
};

export type RequiredSol = {
  totalLamports: number;
  feeLamports: number;
  ataRentLamports: number;
  systemRentLamports: number;
};

export type WithdrawConnection = {
  getTokenAccountBalance(pubkey: PublicKey): Promise<{ value: { amount: string } }>;
  getAccountInfo(pubkey: PublicKey): Promise<{ lamports?: number } | null>;
  getBalance(pubkey: PublicKey): Promise<number>;
  getMinimumBalanceForRentExemption(space: number): Promise<number>;
  getFeeForMessage?(
    message: ReturnType<Transaction["compileMessage"]>,
  ): Promise<{ value: number | null } | null>;
};

export type WithdrawUserKind = "empty" | "low_sol" | "race" | "run_in_progress";

export class WithdrawUserError extends Error {
  readonly kind: WithdrawUserKind;
  readonly needLamports?: number;
  readonly haveLamports?: number;

  constructor(
    kind: WithdrawUserKind,
    message: string,
    extra?: { needLamports?: number; haveLamports?: number },
  ) {
    super(message);
    this.name = "WithdrawUserError";
    this.kind = kind;
    this.needLamports = extra?.needLamports;
    this.haveLamports = extra?.haveLamports;
  }
}

function errorBlob(err: unknown): string {
  if (err == null) return "";
  const e = err as { message?: unknown; logs?: unknown };
  const logs = Array.isArray(e.logs) ? e.logs.map(String).join("\n") : "";
  const message = typeof e.message === "string" ? e.message : "";
  return `${message}\n${logs}\n${String(err)}`;
}

/** Program error name from the IDL `errors` list. Never from a hardcoded number. */
export function programErrorName(err: unknown): string | null {
  if (err == null) return null;
  if (typeof err === "object") {
    const e = err as { error?: { errorCode?: { code?: unknown } } };
    const code = e.error?.errorCode?.code;
    if (typeof code === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(code)) {
      return code;
    }
  }
  const blob = errorBlob(err);
  const named = blob.match(/Error Code:\s*([A-Za-z][A-Za-z0-9]*)/);
  if (named?.[1]) return named[1];
  return null;
}

export function isNamedProgramError(err: unknown, name: string): boolean {
  if (programErrorName(err) === name) return true;
  return new RegExp(`\\b${name}\\b`).test(errorBlob(err));
}

export function isBalanceRaceError(err: unknown, close: boolean): boolean {
  if (isNamedProgramError(err, "InsufficientVault")) return true;
  return close && isNamedProgramError(err, "VaultNotEmpty");
}

export function isRunInProgressError(err: unknown): boolean {
  return isNamedProgramError(err, "RunInProgress");
}

/** Simulation / send failure that means the fee payer cannot pay. */
export function isInsufficientSolError(err: unknown): boolean {
  return /insufficient lamports|insufficient funds|Attempt to debit an account|Transfer: insufficient|account does not have enough SOL/i.test(
    errorBlob(err),
  );
}

export function formatSolLamports(lamports: number): string {
  const sol = lamports / 1_000_000_000;
  if (!Number.isFinite(sol) || sol < 0) return "0";
  return formatGrouped(sol, { min: 0, max: 9 });
}

export function lowSolMessage(
  locale: Locale,
  required: RequiredSol,
  snapshot: WithdrawSnapshot,
): string {
  return translate(locale, "predca.withdrawSolLow", {
    need: formatSolLamports(required.totalLamports),
    have: formatSolLamports(snapshot.solLamports),
    fee: formatSolLamports(required.feeLamports),
    ata: formatSolLamports(snapshot.ataRentLamports),
  });
}

export function solNeedMessage(
  locale: Locale,
  required: RequiredSol,
  snapshot: WithdrawSnapshot,
): string {
  return translate(locale, "predca.withdrawSolNeed", {
    need: formatSolLamports(required.totalLamports),
    fee: formatSolLamports(required.feeLamports),
    ata: formatSolLamports(snapshot.ataRentLamports),
  });
}

async function readFeeLamports(
  connection: WithdrawConnection,
  message?: ReturnType<Transaction["compileMessage"]>,
): Promise<number> {
  if (typeof connection.getFeeForMessage !== "function" || !message) {
    return FALLBACK_SIGNATURE_FEE_LAMPORTS;
  }
  try {
    const quoted = await connection.getFeeForMessage(message);
    const value = quoted?.value;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return value;
    }
  } catch {
    /* Cluster quote unavailable — use the per-signature fallback. */
  }
  return FALLBACK_SIGNATURE_FEE_LAMPORTS;
}

export async function readWithdrawSnapshot(
  connection: WithdrawConnection,
  owner: PublicKey,
  usdcMint: PublicKey,
): Promise<WithdrawSnapshot> {
  const vault = vaultPda(owner)[0];
  const ata = ownerUsdcAta(owner, usdcMint);
  let vaultRaw = BigInt(0);
  try {
    const bal = await connection.getTokenAccountBalance(vault);
    const amount = bal?.value?.amount ?? "0";
    vaultRaw = BigInt(amount);
    if (vaultRaw < BigInt(0)) vaultRaw = BigInt(0);
  } catch (err) {
    if (!isMissingAccountError(err)) throw err;
  }
  const ataInfo = await connection.getAccountInfo(ata);
  const [ataRentLamports, systemRentLamports, solLamports, feeLamports] =
    await Promise.all([
      connection.getMinimumBalanceForRentExemption(SPL_ATA_SPACE),
      connection.getMinimumBalanceForRentExemption(0),
      connection.getBalance(owner),
      readFeeLamports(connection),
    ]);
  return {
    vaultRaw,
    ownerUsdcAtaExists: ataInfo != null,
    solLamports,
    ataRentLamports,
    systemRentLamports,
    feeLamports,
  };
}

/**
 * Fee + ATA rent when the account is missing + rent-exempt floor for the
 * owner's system account, so the wallet is not left rent-paying.
 */
export function requiredSolLamports(
  snapshot: WithdrawSnapshot,
  opts?: { needsAta?: boolean },
): RequiredSol {
  const needsAta = opts?.needsAta !== false;
  const ataRentLamports =
    needsAta && !snapshot.ownerUsdcAtaExists ? snapshot.ataRentLamports : 0;
  return {
    totalLamports:
      snapshot.feeLamports + ataRentLamports + snapshot.systemRentLamports,
    feeLamports: snapshot.feeLamports,
    ataRentLamports,
    systemRentLamports: snapshot.systemRentLamports,
  };
}

export async function buildWithdrawInstructions(
  program: Program<Predca>,
  owner: PublicKey,
  usdcMint: PublicKey,
  opts: { raw: bigint; close: boolean },
): Promise<TransactionInstruction[]> {
  const raw = opts.raw < BigInt(0) ? BigInt(0) : opts.raw;
  const close = opts.close === true;
  if (raw === BigInt(0) && !close) return [];
  if (raw === BigInt(0) && close) {
    return [await program.methods.closeUser().instruction()];
  }
  const ata = ownerUsdcAta(owner, usdcMint);
  const instructions: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(
      owner,
      ata,
      owner,
      usdcMint,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    ),
    await program.methods
      .withdrawUsdc(new BN(raw.toString()))
      .accounts({
        usdcMint,
        ownerUsdc: ata,
      })
      .instruction(),
  ];
  if (close) {
    instructions.push(await program.methods.closeUser().instruction());
  }
  return instructions;
}

export type PlanWithdrawAllInput = {
  connection: WithdrawConnection;
  program: Program<Predca>;
  owner: PublicKey;
  usdcMint: PublicKey;
  close: boolean;
  /** Partial amount from the field. Omit to withdraw the live vault balance. */
  amountRaw?: bigint;
  locale?: Locale;
  blockhash?: string;
};

export type WithdrawAllPlanOk = {
  ok: true;
  snapshot: WithdrawSnapshot;
  required: RequiredSol;
  instructions: TransactionInstruction[];
  raw: bigint;
  close: boolean;
  tx: Transaction;
};

export type WithdrawAllPlanErr = {
  ok: false;
  reason: "empty" | "low_sol";
  message: string;
  snapshot: WithdrawSnapshot;
  required: RequiredSol;
  raw: bigint;
  close: boolean;
  instructions: TransactionInstruction[];
};

export type WithdrawAllPlan = WithdrawAllPlanOk | WithdrawAllPlanErr;

function resolveRaw(amountRaw: bigint | undefined, vaultRaw: bigint): bigint {
  if (amountRaw == null) return vaultRaw;
  if (amountRaw < BigInt(0)) return BigInt(0);
  return amountRaw <= vaultRaw ? amountRaw : vaultRaw;
}

export async function planWithdrawAll(
  input: PlanWithdrawAllInput,
): Promise<WithdrawAllPlan> {
  const locale = input.locale ?? "pl";
  const snapshot = await readWithdrawSnapshot(
    input.connection,
    input.owner,
    input.usdcMint,
  );
  const raw = resolveRaw(input.amountRaw, snapshot.vaultRaw);
  const close = input.close === true;
  const needsAta = raw > BigInt(0);
  const instructions = await buildWithdrawInstructions(
    input.program,
    input.owner,
    input.usdcMint,
    { raw, close },
  );
  const blockhash =
    input.blockhash ??
    "11111111111111111111111111111111";
  const tx = transactionFromInstructions(instructions, input.owner, blockhash);
  let feeLamports = snapshot.feeLamports;
  try {
    feeLamports = await readFeeLamports(
      input.connection,
      instructions.length > 0 ? tx.compileMessage() : undefined,
    );
  } catch {
    feeLamports = snapshot.feeLamports;
  }
  const priced: WithdrawSnapshot = { ...snapshot, feeLamports };
  const required = requiredSolLamports(priced, { needsAta });
  if (instructions.length === 0) {
    return {
      ok: false,
      reason: "empty",
      message: translate(locale, "predca.withdrawEmptyHint"),
      snapshot: priced,
      required,
      raw,
      close,
      instructions,
    };
  }
  if (priced.solLamports < required.totalLamports) {
    return {
      ok: false,
      reason: "low_sol",
      message: lowSolMessage(locale, required, priced),
      snapshot: priced,
      required,
      raw,
      close,
      instructions,
    };
  }
  return {
    ok: true,
    snapshot: priced,
    required,
    instructions,
    raw,
    close,
    tx,
  };
}

export type WithdrawAllDeps = {
  connection: WithdrawConnection;
  program: Program<Predca>;
  owner: PublicKey;
  usdcMint: PublicKey;
  close: boolean;
  amountRaw?: bigint;
  locale?: Locale;
  /** Mainnet price-reference accounts. Empty on devnet and on a plain withdraw. */
  priceRefs?: PublicKey[];
  send: (instructions: TransactionInstruction[]) => Promise<string>;
  getLatestBlockhash: () => Promise<string>;
  onRetry?: (message: string) => void;
};

/**
 * Put as many price-reference accounts as fit on the last instruction.
 * The rest are closed first, in batches of 8, and are not resent on retry.
 */
export function partitionPriceRefs(
  instructions: readonly TransactionInstruction[],
  feePayer: PublicKey,
  blockhash: string,
  refs: readonly PublicKey[],
): { inline: PublicKey[]; overflow: PublicKey[] } {
  if (instructions.length === 0 || refs.length === 0) {
    return { inline: [], overflow: [...refs] };
  }
  const inline: PublicKey[] = [];
  for (const ref of refs) {
    const trial = instructions.map((ix, index) =>
      index === instructions.length - 1 ? withRemainingAccounts(ix, [...inline, ref]) : ix,
    );
    const bytes = legacyPacketBytes(transactionFromInstructions(trial, feePayer, blockhash));
    if (bytes <= LEGACY_TX_PACKET_BYTES) inline.push(ref);
    else break;
  }
  return { inline, overflow: refs.slice(inline.length) };
}

export type WithdrawAllResult = {
  signature: string;
  retried: boolean;
  raw: bigint;
  close: boolean;
  retryMessage?: string;
};

async function planOrThrow(
  deps: WithdrawAllDeps,
  amountRaw: bigint | undefined,
): Promise<WithdrawAllPlanOk> {
  const blockhash = await deps.getLatestBlockhash();
  const planned = await planWithdrawAll({
    connection: deps.connection,
    program: deps.program,
    owner: deps.owner,
    usdcMint: deps.usdcMint,
    close: deps.close,
    amountRaw,
    locale: deps.locale,
    blockhash,
  });
  if (!planned.ok) {
    throw new WithdrawUserError(planned.reason, planned.message, {
      needLamports: planned.required.totalLamports,
      haveLamports: planned.snapshot.solLamports,
    });
  }
  return planned;
}

function mapSendError(
  err: unknown,
  close: boolean,
  locale: Locale,
  snapshot: WithdrawSnapshot,
  required: RequiredSol,
): never {
  if (close && isRunInProgressError(err)) {
    throw new WithdrawUserError(
      "run_in_progress",
      translate(locale, "predca.withdrawRunInProgress"),
    );
  }
  if (isInsufficientSolError(err)) {
    throw new WithdrawUserError("low_sol", lowSolMessage(locale, required, snapshot), {
      needLamports: required.totalLamports,
      haveLamports: snapshot.solLamports,
    });
  }
  throw err;
}

/**
 * Fresh snapshot → SOL gate → one send. InsufficientVault / VaultNotEmpty
 * (close) rebuilds from a new snapshot and retries exactly once. That
 * counter is independent of the stale-blockhash retry inside `send`.
 */
export async function withdrawAllFlow(
  deps: WithdrawAllDeps,
): Promise<WithdrawAllResult> {
  const locale = deps.locale ?? "pl";
  const close = deps.close === true;
  const refs = close ? (deps.priceRefs ?? []) : [];
  let overflowSent = false;
  const sendPlanned = async (planned: WithdrawAllPlanOk): Promise<string> => {
    if (refs.length === 0) return deps.send(planned.instructions);
    const blockhash = planned.tx.recentBlockhash;
    if (!blockhash) throw new Error("Withdraw plan is missing a blockhash");
    const split = partitionPriceRefs(
      planned.instructions,
      deps.owner,
      blockhash,
      refs,
    );
    if (!overflowSent && split.overflow.length > 0) {
      for (const batch of batchesOf(split.overflow)) {
        await deps.send(
          batch.map((priceRef) => closePriceRefInstruction(deps.program.programId, deps.owner, priceRef)),
        );
      }
      overflowSent = true;
    }
    const instructions = planned.instructions.map((ix, index) =>
      index === planned.instructions.length - 1 ? withRemainingAccounts(ix, split.inline) : ix,
    );
    return deps.send(instructions);
  };
  const first = await planOrThrow(deps, deps.amountRaw);
  try {
    const signature = await sendPlanned(first);
    return { signature, retried: false, raw: first.raw, close };
  } catch (err) {
    if (!isBalanceRaceError(err, close)) {
      mapSendError(err, close, locale, first.snapshot, first.required);
    }
    const retryMessage = translate(locale, "predca.withdrawBalanceChanged");
    deps.onRetry?.(retryMessage);
    const second = await planOrThrow(deps, deps.amountRaw);
    try {
      const signature = await sendPlanned(second);
      return {
        signature,
        retried: true,
        raw: second.raw,
        close,
        retryMessage,
      };
    } catch (err2) {
      if (isBalanceRaceError(err2, close)) {
        throw new WithdrawUserError(
          "race",
          translate(locale, "predca.withdrawBalanceRace"),
        );
      }
      mapSendError(err2, close, locale, second.snapshot, second.required);
    }
  }
}
