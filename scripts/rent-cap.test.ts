/**
 * Admin rent cap. Offline. No devnet or mainnet transaction is sent.
 * The ceiling is read from ProgramConfig. 100 and 1000 are brief bounds, not a Jupiter price.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  PROGRAM_CONFIG_DISC,
  PROGRAM_CONFIG_LEN,
  decodeBeta,
} from "../lib/beta-limits";
import { translate } from "../lib/i18n";
import {
  SET_RENT_CAP_DISC,
  setRentCapInstruction,
} from "../lib/mainnet-ix";
import {
  RENT_CAP_ACCOUNT_LEN,
  RENT_CAP_MAX_USD,
  RENT_CAP_MIN_USD,
  RENT_CAP_OFFSET,
  decodeRentUsdcPerSol,
  formatRentCapUsd,
  parseRentCapUsd,
} from "../lib/mint-admin";
import { PREDCA_MAINNET_PROGRAM } from "../lib/program-ids";

function read(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function writeU64(data: Uint8Array, offset: number, value: bigint): void {
  const mask = BigInt(0xff);
  for (let i = 0; i < 8; i++) {
    data[offset + i] = Number((value >> (BigInt(8) * BigInt(i))) & mask);
  }
}

function configAccount(rent: bigint, len = RENT_CAP_ACCOUNT_LEN, flag = 1): Uint8Array {
  const data = new Uint8Array(len);
  data.set(PROGRAM_CONFIG_DISC, 0);
  if (len > 76) data[76] = flag;
  if (len >= RENT_CAP_OFFSET + 8) writeU64(data, RENT_CAP_OFFSET, rent);
  return data;
}

test("ProgramConfig length check stays below, and the new field is read only at offset 109", () => {
  assert.equal(PROGRAM_CONFIG_LEN, 77);
  assert.equal(RENT_CAP_OFFSET, 109);
  assert.equal(RENT_CAP_ACCOUNT_LEN, 117);
  const src = read("../lib/beta-limits.ts");
  assert.match(src, /data\.length < PROGRAM_CONFIG_LEN/);
  assert.doesNotMatch(src, /rent_usdc_per_sol|RENT_CAP_/);

  const full = configAccount(BigInt(300_000_000));
  assert.equal(decodeBeta(full), true);
  assert.equal(decodeBeta(configAccount(BigInt(300_000_000), PROGRAM_CONFIG_LEN, 0)), false);
  assert.equal(decodeRentUsdcPerSol(full), BigInt(300_000_000));
  assert.equal(formatRentCapUsd(BigInt(300_000_000)), "300");

  assert.equal(decodeRentUsdcPerSol(full.subarray(0, 116)), null);
  assert.equal(decodeRentUsdcPerSol(full.subarray(0, 109)), null);
  assert.equal(decodeRentUsdcPerSol(null), null);
  assert.equal(decodeRentUsdcPerSol(undefined), null);
  const foreign = configAccount(BigInt(100_000_000));
  foreign[0] ^= 1;
  assert.equal(decodeRentUsdcPerSol(foreign), null);
  assert.equal(decodeBeta(foreign), null);

  const low = configAccount(BigInt(100_000_000));
  const high = configAccount(BigInt(1_000_000_000));
  assert.equal(decodeRentUsdcPerSol(low), BigInt(100_000_000));
  assert.equal(decodeRentUsdcPerSol(high), BigInt(1_000_000_000));
  assert.equal(decodeRentUsdcPerSol(configAccount(BigInt(0))), BigInt(0));
});

test("validation accepts 100 and 1000 and rejects 99.99 and 1000.01 before a transaction", () => {
  assert.equal(RENT_CAP_MIN_USD, 100);
  assert.equal(RENT_CAP_MAX_USD, 1000);
  const min = parseRentCapUsd("100");
  const max = parseRentCapUsd("1000");
  const start = parseRentCapUsd("300");
  assert.equal(min.ok, true);
  assert.equal(max.ok, true);
  assert.equal(start.ok, true);
  if (!min.ok || !max.ok || !start.ok) return;
  assert.equal(min.raw, BigInt(100_000_000));
  assert.equal(max.raw, BigInt(1_000_000_000));
  assert.equal(start.raw, BigInt(300_000_000));
  assert.equal(min.usdText, "100");
  assert.equal(max.usdText, "1000");

  const half = parseRentCapUsd("100,5");
  assert.equal(half.ok, true);
  if (half.ok) {
    assert.equal(half.raw, BigInt(100_500_000));
    assert.equal(half.usdText, "100.5");
  }
  assert.equal(parseRentCapUsd(" 1000.000000 ").ok, true);

  for (const text of ["99.99", "1000.01", "99,99", "1000,01", "99", "1001", "0", "99.999999"]) {
    const parsed = parseRentCapUsd(text);
    assert.equal(parsed.ok, false, text);
    if (!parsed.ok) assert.equal(parsed.reason, "range", text);
  }
  assert.deepEqual(parseRentCapUsd(""), { ok: false, reason: "empty" });
  assert.deepEqual(parseRentCapUsd("abc"), { ok: false, reason: "format" });
  assert.deepEqual(parseRentCapUsd("100.0000001"), { ok: false, reason: "format" });
  assert.equal(parseRentCapUsd("300").ok, true);
});

test("set_rent_cap matches the mainnet IDL and writes the typed ceiling", () => {
  const idl = JSON.parse(read("../idl/predca-mainnet.json")) as {
    instructions: { name: string; discriminator: number[]; args: { name: string; type: string }[] }[];
    types?: { name: string; type?: { fields?: { name: string }[] } }[];
    errors?: { code: number; name: string }[];
  };
  const ix = idl.instructions.find((row) => row.name === "set_rent_cap");
  assert.ok(ix);
  assert.deepEqual(ix.discriminator, [...SET_RENT_CAP_DISC]);
  assert.deepEqual(ix.args, [{ name: "rent_usdc_per_sol", type: "u64" }]);
  const fields = idl.types?.find((row) => row.name === "ProgramConfig")?.type?.fields ?? [];
  assert.equal(fields.at(-1)?.name, "rent_usdc_per_sol");
  assert.equal(fields.some((field) => field.name === "beta"), true);
  const fee = idl.instructions.find((row) => row.name === "set_fee_config");
  assert.equal(fee?.args.some((arg) => arg.name === "rent_usdc_per_sol"), false);
  assert.equal(idl.errors?.some((row) => row.code === 6035 && row.name === "RentCapOutOfRange"), true);

  const program = new PublicKey(PREDCA_MAINNET_PROGRAM);
  const authority = Keypair.generate().publicKey;
  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program);
  const built = setRentCapInstruction(program, authority, BigInt(300_000_000));
  assert.equal(built.programId.toBase58(), program.toBase58());
  assert.equal(built.data.length, 16);
  assert.deepEqual([...built.data.subarray(0, 8)], [...SET_RENT_CAP_DISC]);
  assert.equal(built.data.readBigUInt64LE(8), BigInt(300_000_000));
  assert.equal(built.keys.length, 2);
  assert.equal(built.keys[0]?.pubkey.toBase58(), authority.toBase58());
  assert.equal(built.keys[0]?.isSigner, true);
  assert.equal(built.keys[0]?.isWritable, false);
  assert.equal(built.keys[1]?.pubkey.toBase58(), config.toBase58());
  assert.equal(built.keys[1]?.isSigner, false);
  assert.equal(built.keys[1]?.isWritable, true);
});

test("the admin panel shows the chain cap and saves it only after confirmation", () => {
  assert.equal(translate("pl", "settings.admin.rentCap"), "Limit rentu (USD za SOL)");
  assert.equal(translate("pl", "settings.admin.rentCapSave"), "Zapisz");
  assert.equal(
    translate("pl", "settings.admin.rentCapConfirm", { usd: "300" }),
    "Ustawić limit rentu na 300 USD za SOL? Potwierdź podpisem.",
  );
  assert.match(translate("pl", "settings.admin.rentCapRange"), /100/);
  assert.match(translate("pl", "settings.admin.rentCapRange"), /1000/);
  assert.match(translate("pl", "settings.admin.rentCapUnknown"), /niedostępny/);
  assert.equal(translate("en", "settings.admin.rentCap"), "Rent cap (USD per SOL)");
  assert.equal(translate("en", "settings.admin.rentCapSave"), "Save");
  assert.match(translate("en", "settings.admin.rentCapConfirm", { usd: "1000" }), /1000 USD per SOL/);
  assert.match(translate("en", "settings.admin.rentCapRange"), /100/);
  assert.match(translate("en", "settings.admin.rentCapRange"), /1000/);
  assert.match(translate("en", "settings.admin.rentCapUnknown"), /unavailable/);

  const panel = read("../components/MintAdminPanel.tsx");
  assert.match(panel, /showAdminPanel/);
  assert.match(panel, /decodeRentUsdcPerSol/);
  assert.match(panel, /settings\.admin\.rentCap/);
  assert.match(panel, /settings\.admin\.rentCapSave/);
  assert.match(panel, /settings\.admin\.rentCapConfirm/);
  assert.match(panel, /parseRentCapUsd/);
  assert.doesNotMatch(panel, /300_000_000|100_000_000|1_000_000_000/);
  const sendAt = panel.indexOf("async function sendPending");
  const send = panel.slice(sendAt, panel.indexOf("return (", sendAt));
  const rentAt = send.indexOf('pending.kind === "rent"');
  const parseAt = send.indexOf("parseRentCapUsd", rentAt);
  const ixAt = send.indexOf("setRentCapInstruction", parseAt);
  assert.ok(rentAt >= 0 && parseAt > rentAt && ixAt > parseAt);
  assert.match(send.slice(parseAt, ixAt), /if \(!parsed\.ok\)/);
  const listAt = send.indexOf('pending.kind === "init"', rentAt);
  assert.ok(listAt > ixAt);
  assert.match(send.slice(rentAt, listAt), /sendOwnerIxs\(\[ix\], "rent_cap"\)/);
  assert.doesNotMatch(send.slice(rentAt, listAt), /sendOwnerIxs\(\[ix\], "admin"\)/);
  assert.match(send.slice(listAt), /sendOwnerIxs\(\[ix\], "admin"\)/);
});
