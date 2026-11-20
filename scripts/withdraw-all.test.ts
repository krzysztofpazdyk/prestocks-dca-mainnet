/**
 * noir 6.0.3 withdraw-all. Offline. RPC and wallet are mocked.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AnchorProvider } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { APP_VERSION } from "../lib/app-version";
import { legacyPacketBytes } from "../lib/buy-ata";
import { translate } from "../lib/i18n";
import { MOCK_USDC_MINT, getProgram, ownerUsdcAta, userConfigPda, vaultPda } from "../lib/predca";
import { SPL_ATA_SPACE } from "../lib/rent-quote";
import {
  FALLBACK_SIGNATURE_FEE_LAMPORTS,
  WithdrawUserError,
  buildWithdrawInstructions,
  isBalanceRaceError,
  isNamedProgramError,
  isRunInProgressError,
  planWithdrawAll,
  programErrorName,
  readWithdrawSnapshot,
  requiredSolLamports,
  withdrawAllFlow,
} from "../lib/withdraw-all";

const SIG = "1".repeat(88);
const WITHDRAW_DISC = Buffer.from([114, 49, 72, 184, 27, 156, 243, 155]);
const CLOSE_DISC = Buffer.from([86, 219, 138, 140, 236, 24, 118, 200]);
const ATA_RENT = 2_039_280;
const SYSTEM_RENT = 890_880;
const FEE = 5_000;

function blockhash(): string {
  return Keypair.generate().publicKey.toBase58();
}

function makeProgram(owner: PublicKey) {
  const rpc = new Connection("http://127.0.0.1:1", "confirmed");
  const wallet = {
    publicKey: owner,
    signTransaction: async <T>(tx: T) => tx,
    signAllTransactions: async <T>(txs: T[]) => txs,
  };
  const provider = new AnchorProvider(rpc, wallet, { commitment: "confirmed" });
  return { program: getProgram(provider), rpc };
}

type VaultState = {
  vaultRaw: bigint | (() => bigint);
  vaultMissing?: boolean;
  ataExists: boolean;
  sol: number;
  ataRent?: number;
  systemRent?: number;
  fee?: number | null;
  feeThrows?: boolean;
};

function attachRpc(rpc: Connection, state: VaultState) {
  const ataRent = state.ataRent ?? ATA_RENT;
  const systemRent = state.systemRent ?? SYSTEM_RENT;
  const spaces: number[] = [];
  rpc.getTokenAccountBalance = (async (pubkey: PublicKey) => {
    void pubkey;
    if (state.vaultMissing) throw new Error("could not find account");
    const raw = typeof state.vaultRaw === "function" ? state.vaultRaw() : state.vaultRaw;
    return {
      context: { slot: 1 },
      value: {
        amount: raw.toString(),
        decimals: 6,
        uiAmount: Number(raw) / 1e6,
        uiAmountString: String(Number(raw) / 1e6),
      },
    };
  }) as Connection["getTokenAccountBalance"];
  rpc.getAccountInfo = (async () => {
    if (!state.ataExists) return null;
    return { lamports: ataRent, data: Buffer.alloc(0), owner: TOKEN_PROGRAM_ID, executable: false, rentEpoch: 0 };
  }) as Connection["getAccountInfo"];
  rpc.getBalance = (async () => state.sol) as Connection["getBalance"];
  rpc.getMinimumBalanceForRentExemption = (async (space: number) => {
    spaces.push(space);
    return space === 0 ? systemRent : ataRent;
  }) as Connection["getMinimumBalanceForRentExemption"];
  rpc.getFeeForMessage = (async () => {
    if (state.feeThrows) throw new Error("fee unavailable");
    if (state.fee === null) return { context: { slot: 1 }, value: null };
    return { context: { slot: 1 }, value: state.fee ?? FEE };
  }) as Connection["getFeeForMessage"];
  rpc.getLatestBlockhash = (async () => ({
    blockhash: blockhash(),
    lastValidBlockHeight: 1,
  })) as Connection["getLatestBlockhash"];
  return { spaces };
}

function namedErr(name: string, extra = ""): Error {
  const err = new Error(`Error Code: ${name}. Error Number: 0. ${extra}`);
  (err as { error?: { errorCode?: { code: string } } }).error = {
    errorCode: { code: name },
  };
  return err;
}

function isAta(ix: { programId: PublicKey }): boolean {
  return ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID);
}

function isWithdraw(ix: { data: Uint8Array; programId: PublicKey }): boolean {
  const data = Buffer.from(ix.data);
  return data.subarray(0, 8).equals(WITHDRAW_DISC);
}

function isClose(ix: { data: Uint8Array }): boolean {
  const data = Buffer.from(ix.data);
  return data.subarray(0, 8).equals(CLOSE_DISC);
}

function withdrawAmount(ix: { data: Uint8Array }): bigint {
  return Buffer.from(ix.data).readBigUInt64LE(8);
}

test("ATA missing: idempotent create then withdraw of the live vault balance", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(1_500_000), ataExists: false, sol: 10_000_000 });
  const planned = await planWithdrawAll({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "pl",
    blockhash: blockhash(),
  });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.equal(planned.instructions.length, 2);
  assert.equal(isAta(planned.instructions[0]), true);
  assert.equal(isWithdraw(planned.instructions[1]), true);
  assert.equal(withdrawAmount(planned.instructions[1]), BigInt(1_500_000));
  const ata = planned.instructions[0];
  assert.equal(ata.keys[0].pubkey.toBase58(), owner.toBase58());
  assert.equal(ata.keys[1].pubkey.toBase58(), ownerUsdcAta(owner, usdc).toBase58());
  assert.equal(ata.keys[2].pubkey.toBase58(), owner.toBase58());
  assert.equal(ata.keys[3].pubkey.toBase58(), usdc.toBase58());
  assert.equal(
    ata.keys.some((key) => key.pubkey.equals(TOKEN_PROGRAM_ID)),
    true,
  );
  assert.equal(
    ata.keys.some((key) => key.pubkey.equals(TOKEN_2022_PROGRAM_ID)),
    false,
  );
  assert.equal(planned.required.ataRentLamports, ATA_RENT);
  assert.equal(planned.required.totalLamports, FEE + ATA_RENT + SYSTEM_RENT);
});

test("ATA present still prepends the idempotent create and omits ATA rent", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(2_000_000), ataExists: true, sol: 10_000_000 });
  const planned = await planWithdrawAll({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "en",
    blockhash: blockhash(),
  });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.equal(planned.instructions.length, 2);
  assert.equal(isAta(planned.instructions[0]), true);
  assert.equal(isWithdraw(planned.instructions[1]), true);
  assert.equal(planned.required.ataRentLamports, 0);
  assert.equal(planned.required.totalLamports, FEE + SYSTEM_RENT);
});

test("withdraw all + close is ATA, withdraw, close_user in one packet under 1232 B", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(3_000_000), ataExists: false, sol: 10_000_000 });
  const planned = await planWithdrawAll({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: true,
    locale: "pl",
    blockhash: blockhash(),
  });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.equal(planned.instructions.length, 3);
  assert.equal(isAta(planned.instructions[0]), true);
  assert.equal(isWithdraw(planned.instructions[1]), true);
  assert.equal(isClose(planned.instructions[2]), true);
  const closeIx = planned.instructions[2];
  assert.equal(closeIx.keys.length, 4);
  assert.equal(closeIx.keys[0].pubkey.toBase58(), owner.toBase58());
  assert.equal(closeIx.keys[1].pubkey.toBase58(), userConfigPda(owner)[0].toBase58());
  assert.equal(closeIx.keys[2].pubkey.toBase58(), vaultPda(owner)[0].toBase58());
  assert.equal(closeIx.keys[3].pubkey.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  const bytes = legacyPacketBytes(planned.tx);
  assert.equal(bytes <= 1232, true, `packet is ${bytes} bytes`);
});

test("empty vault + close is close_user only; empty without close sends nothing", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(0), ataExists: false, sol: 10_000_000 });
  const closeOnly = await buildWithdrawInstructions(program, owner, usdc, {
    raw: BigInt(0),
    close: true,
  });
  assert.equal(closeOnly.length, 1);
  assert.equal(isClose(closeOnly[0]), true);
  assert.equal(isAta(closeOnly[0]), false);
  const empty = await planWithdrawAll({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "pl",
    blockhash: blockhash(),
  });
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.reason, "empty");
  assert.equal(empty.instructions.length, 0);
  assert.match(empty.message, /pusty/i);
});

test("the instruction amount is the fresh vault read, not a stale click value", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  let vault = BigInt(1_000_000);
  attachRpc(rpc, { vaultRaw: () => vault, ataExists: true, sol: 10_000_000 });
  vault = BigInt(2_250_000);
  const planned = await planWithdrawAll({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "pl",
    blockhash: blockhash(),
  });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.equal(withdrawAmount(planned.instructions[1]), BigInt(2_250_000));
  const partial = await buildWithdrawInstructions(program, owner, usdc, {
    raw: BigInt(400_000),
    close: false,
  });
  assert.equal(isAta(partial[0]), true);
  assert.equal(withdrawAmount(partial[1]), BigInt(400_000));
});

test("InsufficientVault rereads and retries once with the new balance", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  let vault = BigInt(5_000_000);
  attachRpc(rpc, { vaultRaw: () => vault, ataExists: true, sol: 10_000_000 });
  let sends = 0;
  const sent: bigint[] = [];
  const notices: string[] = [];
  const result = await withdrawAllFlow({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "pl",
    getLatestBlockhash: async () => blockhash(),
    onRetry: (message) => notices.push(message),
    send: async (ixs) => {
      sends += 1;
      sent.push(withdrawAmount(ixs[1]));
      if (sends === 1) {
        vault = BigInt(4_000_000);
        throw namedErr("InsufficientVault");
      }
      return SIG;
    },
  });
  assert.equal(sends, 2);
  assert.deepEqual(sent, [BigInt(5_000_000), BigInt(4_000_000)]);
  assert.equal(result.retried, true);
  assert.match(notices[0] ?? "", /ponownie/);
  assert.equal(result.signature, SIG);
});

test("VaultNotEmpty on close rereads, withdraws the new amount, close stays last", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  let vault = BigInt(0);
  attachRpc(rpc, { vaultRaw: () => vault, ataExists: true, sol: 10_000_000 });
  let sends = 0;
  const result = await withdrawAllFlow({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: true,
    locale: "en",
    getLatestBlockhash: async () => blockhash(),
    send: async (ixs) => {
      sends += 1;
      if (sends === 1) {
        assert.equal(ixs.length, 1);
        assert.equal(isClose(ixs[0]), true);
        vault = BigInt(750_000);
        throw namedErr("VaultNotEmpty");
      }
      assert.equal(ixs.length, 3);
      assert.equal(isAta(ixs[0]), true);
      assert.equal(withdrawAmount(ixs[1]), BigInt(750_000));
      assert.equal(isClose(ixs[2]), true);
      return SIG;
    },
  });
  assert.equal(sends, 2);
  assert.equal(result.retried, true);
  assert.equal(result.close, true);
});

test("two balance-race errors stop after the second send", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(1_000_000), ataExists: true, sol: 10_000_000 });
  let sends = 0;
  await assert.rejects(
    () =>
      withdrawAllFlow({
        connection: rpc,
        program,
        owner,
        usdcMint: usdc,
        close: false,
        locale: "pl",
        getLatestBlockhash: async () => blockhash(),
        send: async () => {
          sends += 1;
          throw namedErr("InsufficientVault");
        },
      }),
    (err: unknown) => {
      assert.equal(err instanceof WithdrawUserError, true);
      assert.equal((err as WithdrawUserError).kind, "race");
      assert.match((err as Error).message, /zbyt szybko|too quickly/i);
      return true;
    },
  );
  assert.equal(sends, 2);
});

test("RunInProgress does not retry", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(1_000_000), ataExists: true, sol: 10_000_000 });
  let sends = 0;
  await assert.rejects(
    () =>
      withdrawAllFlow({
        connection: rpc,
        program,
        owner,
        usdcMint: usdc,
        close: true,
        locale: "pl",
        getLatestBlockhash: async () => blockhash(),
        send: async () => {
          sends += 1;
          throw namedErr("RunInProgress");
        },
      }),
    (err: unknown) => {
      assert.equal(err instanceof WithdrawUserError, true);
      assert.equal((err as WithdrawUserError).kind, "run_in_progress");
      assert.match((err as Error).message, /Trwa zakup/);
      return true;
    },
  );
  assert.equal(sends, 1);
  assert.equal(isRunInProgressError(namedErr("RunInProgress")), true);
  assert.equal(isBalanceRaceError(namedErr("RunInProgress"), true), false);
});

test("stale-blockhash retry inside send does not consume the balance retry", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  let vault = BigInt(2_000_000);
  attachRpc(rpc, { vaultRaw: () => vault, ataExists: true, sol: 10_000_000 });
  let inner = 0;
  let flowSends = 0;
  const result = await withdrawAllFlow({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "en",
    getLatestBlockhash: async () => blockhash(),
    send: async (ixs) => {
      flowSends += 1;
      const attempt = async () => {
        inner += 1;
        if (inner === 1) throw new Error("Blockhash not found");
        if (flowSends === 1) {
          vault = BigInt(1_800_000);
          throw namedErr("InsufficientVault");
        }
        void ixs;
        return SIG;
      };
      try {
        return await attempt();
      } catch (err) {
        if (/blockhash not found/i.test(String(err))) return await attempt();
        throw err;
      }
    },
  });
  assert.equal(flowSends, 2);
  assert.equal(inner, 3);
  assert.equal(result.retried, true);
});

test("too little SOL blocks before send, with and without ATA rent, exact boundary passes", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  const needWithAta = FEE + ATA_RENT + SYSTEM_RENT;
  attachRpc(rpc, {
    vaultRaw: BigInt(1_000_000),
    ataExists: false,
    sol: needWithAta - 1,
  });
  let sends = 0;
  await assert.rejects(
    () =>
      withdrawAllFlow({
        connection: rpc,
        program,
        owner,
        usdcMint: usdc,
        close: false,
        locale: "pl",
        getLatestBlockhash: async () => blockhash(),
        send: async () => {
          sends += 1;
          return SIG;
        },
      }),
    (err: unknown) => {
      assert.equal(err instanceof WithdrawUserError, true);
      const blocked = err as WithdrawUserError;
      assert.equal(blocked.kind, "low_sol");
      assert.equal(blocked.needLamports, needWithAta);
      assert.equal(blocked.haveLamports, needWithAta - 1);
      assert.match(blocked.message, /potrzeba/);
      assert.match(blocked.message, /masz/);
      return true;
    },
  );
  assert.equal(sends, 0);

  const needNoAta = FEE + SYSTEM_RENT;
  attachRpc(rpc, {
    vaultRaw: BigInt(1_000_000),
    ataExists: true,
    sol: needNoAta - 1,
  });
  await assert.rejects(
    () =>
      withdrawAllFlow({
        connection: rpc,
        program,
        owner,
        usdcMint: usdc,
        close: false,
        locale: "en",
        getLatestBlockhash: async () => blockhash(),
        send: async () => {
          sends += 1;
          return SIG;
        },
      }),
    (err: unknown) => {
      assert.equal((err as WithdrawUserError).kind, "low_sol");
      assert.equal((err as WithdrawUserError).needLamports, needNoAta);
      return true;
    },
  );
  assert.equal(sends, 0);

  attachRpc(rpc, {
    vaultRaw: BigInt(1_000_000),
    ataExists: true,
    sol: needNoAta,
  });
  const ok = await withdrawAllFlow({
    connection: rpc,
    program,
    owner,
    usdcMint: usdc,
    close: false,
    locale: "pl",
    getLatestBlockhash: async () => blockhash(),
    send: async () => {
      sends += 1;
      return SIG;
    },
  });
  assert.equal(sends, 1);
  assert.equal(ok.signature, SIG);
});

test("withdraw-all never calls fetch, including retries and close", async () => {
  const owner = Keypair.generate().publicKey;
  const { program, rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  attachRpc(rpc, { vaultRaw: BigInt(1_000_000), ataExists: true, sol: 10_000_000 });
  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("fetch blocked");
  }) as typeof fetch;
  try {
    let vault = BigInt(1_000_000);
    attachRpc(rpc, { vaultRaw: () => vault, ataExists: true, sol: 10_000_000 });
    let sends = 0;
    await withdrawAllFlow({
      connection: rpc,
      program,
      owner,
      usdcMint: usdc,
      close: false,
      locale: "pl",
      getLatestBlockhash: async () => blockhash(),
      send: async () => {
        sends += 1;
        if (sends === 1) {
          vault = BigInt(900_000);
          throw namedErr("InsufficientVault");
        }
        return SIG;
      },
    });
    await withdrawAllFlow({
      connection: rpc,
      program,
      owner,
      usdcMint: usdc,
      close: false,
      amountRaw: BigInt(100_000),
      locale: "en",
      getLatestBlockhash: async () => blockhash(),
      send: async () => SIG,
    });
    await withdrawAllFlow({
      connection: rpc,
      program,
      owner,
      usdcMint: usdc,
      close: true,
      locale: "pl",
      getLatestBlockhash: async () => blockhash(),
      send: async () => SIG,
    });
    assert.equal(fetches, 0);
  } finally {
    globalThis.fetch = previous;
  }
  const src = readFileSync(new URL("../lib/withdraw-all.ts", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import .+$/gm)].map((row) => row[0]).join("\n");
  assert.doesNotMatch(imports, /keeper-client/);
  assert.doesNotMatch(imports, /dca-api/);
  assert.doesNotMatch(imports, /keeper-prefs-sync/);
  assert.doesNotMatch(imports, /keeper-enabled/);
});

test("i18n keys, Overview buttons, version 6.0.4, and IDL names not numbers", () => {
  const keys = [
    "predca.withdrawAll",
    "predca.withdrawAllClose",
    "predca.withdrawAllPreview",
    "predca.withdrawSolNeed",
    "predca.withdrawSolLow",
    "predca.withdrawPrestocksNote",
    "predca.withdrawEmptyHint",
    "predca.withdrawBalanceChanged",
    "predca.withdrawBalanceRace",
    "predca.withdrawRunInProgress",
  ];
  for (const key of keys) {
    const pl = translate("pl", key);
    const en = translate("en", key);
    assert.ok(pl.length > 0, key);
    assert.ok(en.length > 0, key);
    assert.notEqual(pl, key);
    assert.notEqual(en, key);
  }
  assert.match(translate("pl", "predca.withdrawPrestocksNote"), /portfelu/);
  assert.match(translate("en", "predca.withdrawPrestocksNote"), /wallet/);
  assert.equal(translate("pl", "predca.withdrawAll"), "Wypłać wszystko");
  assert.equal(translate("en", "predca.withdrawAll"), "Withdraw all");
  const overview = readFileSync(
    new URL("../components/OverviewView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(overview, /predca\.withdrawAll/);
  assert.match(overview, /predca\.withdrawAllClose/);
  assert.match(overview, /predca\.withdrawPrestocksNote/);
  assert.match(overview, /closeAccountUi/);
  const hook = readFileSync(new URL("../lib/hooks/usePredca.ts", import.meta.url), "utf8");
  assert.match(hook, /withdrawAllFlow/);
  assert.match(hook, /kind: "withdraw"/);
  assert.equal(APP_VERSION, "6.0.4");
  assert.equal(programErrorName(namedErr("InsufficientVault")), "InsufficientVault");
  assert.equal(isNamedProgramError(namedErr("VaultNotEmpty"), "VaultNotEmpty"), true);
  assert.equal(isNamedProgramError({ message: "custom program error: 0x1772" }, "InsufficientVault"), false);
});

test("snapshot rent comes from RPC and fee falls back to 5000 lamports per signature", async () => {
  const owner = Keypair.generate().publicKey;
  const { rpc } = makeProgram(owner);
  const usdc = new PublicKey(MOCK_USDC_MINT);
  const { spaces } = attachRpc(rpc, {
    vaultMissing: true,
    vaultRaw: BigInt(0),
    ataExists: false,
    sol: 1_000_000,
    fee: null,
  });
  const snap = await readWithdrawSnapshot(rpc, owner, usdc);
  assert.equal(snap.vaultRaw, BigInt(0));
  assert.equal(snap.ownerUsdcAtaExists, false);
  assert.equal(snap.ataRentLamports, ATA_RENT);
  assert.equal(snap.systemRentLamports, SYSTEM_RENT);
  assert.equal(snap.feeLamports, FALLBACK_SIGNATURE_FEE_LAMPORTS);
  assert.equal(spaces.includes(SPL_ATA_SPACE), true);
  assert.equal(spaces.includes(0), true);
  const required = requiredSolLamports(snap, { needsAta: true });
  assert.equal(required.ataRentLamports, ATA_RENT);
  const noAta = requiredSolLamports(snap, { needsAta: false });
  assert.equal(noAta.ataRentLamports, 0);
});
