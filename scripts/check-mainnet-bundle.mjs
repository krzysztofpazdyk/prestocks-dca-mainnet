/**
 * Hard checks for a mainnet static export.
 * Prints pass/fail labels only. Does not print env values or bundle text.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PROGRAM = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
const ROOT = "out/_next/static";

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (name.endsWith(".js")) out.push(path);
  }
  return out;
}

function fail(messages) {
  for (const message of messages) console.error(`FAIL ${message}`);
  process.exit(1);
}

let files;
try {
  files = walk(ROOT);
} catch {
  fail([`missing client bundle ${ROOT}`]);
}
if (files.length === 0) fail(["no client js under " + ROOT]);

const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
const failures = [];

function inlined(key, value) {
  const quoted = JSON.stringify(value);
  return (
    text.includes(`${key}:${quoted}`) ||
    text.includes(`${key}: ${quoted}`) ||
    text.includes(`${key}:'${value}'`) ||
    text.includes(`${key}: '${value}'`)
  );
}

if (!inlined("NEXT_PUBLIC_CLUSTER", "mainnet")) {
  failures.push("NEXT_PUBLIC_CLUSTER is not inlined to mainnet");
}
if (!text.includes("solana:mainnet")) {
  failures.push("Privy chain solana:mainnet missing from the client bundle");
}
if (!text.includes(USDC)) {
  failures.push("usdc mint missing from the client bundle");
}
if (!text.includes(PROGRAM)) {
  failures.push("mainnet program id missing from the client bundle");
}
if (!text.includes("6.0.5")) {
  failures.push("APP_VERSION 6.0.5 missing from the client bundle");
}
if (!/\bMAINNET\b/.test(text)) {
  failures.push("MAINNET badge missing from the client bundle");
}
// Audited bug: a default like `e=r.env`. Skip library checks (`!==r.env`,
// `$.env[key]`), the webpack polyfill `a.env={}`, and `environment`.
if (/process\.env(?![\w.[])/.test(text)) {
  failures.push("client bundle reads the process.env object");
}
if (/(?<![=!<>])=\s*[A-Za-z_$][\w$]*\.env(?![\w.[])/.test(text)) {
  failures.push("client bundle reads a dynamic env object");
}

if (failures.length) fail(failures);
console.log(`ok mainnet client bundle (${files.length} js files)`);
