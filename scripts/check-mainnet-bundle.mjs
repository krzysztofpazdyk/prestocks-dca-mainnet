/**
 * Hard checks for a mainnet static export.
 * Prints pass/fail labels only. Does not print env values, lengths, or bundle text.
 * Outside CI, a missing or unusable keeper secret prints one skip warning
 * and does not by itself change the exit code. In CI that gap fails the run.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { publishesNextVersion, shouldRunMainnetBundleCheck } from "./static-export.mjs";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PROGRAM = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
const STATIC_ROOT = "out/_next/static";
const EXPORT_ROOT = "out";
const TEXT_EXT = new Set([
  ".html",
  ".htm",
  ".js",
  ".mjs",
  ".json",
  ".txt",
  ".map",
  ".css",
  ".svg",
]);
const SOLANA_RPC_HOSTS = new Set([
  "api.devnet.solana.com",
  "api.mainnet-beta.solana.com",
  "api.mainnet.solana.com",
  "api.testnet.solana.com",
]);
const RPC_KEY = /^(rpc|rpcUrl|rpc_url|solanaRpc|solana_rpc|HELIUS_RPC_URL|NEXT_PUBLIC_RPC_URL|NEXT_PUBLIC_SOLANA_RPC)$/i;

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (name.endsWith(".js")) out.push(path);
  }
  return out;
}

function walkText(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) walkText(path, out);
    else if (TEXT_EXT.has(extname(name).toLowerCase())) out.push(path);
  }
}

function relName(root, file) {
  return relative(root, file).split("\\").join("/");
}

function fail(messages) {
  for (const message of messages) console.error(`FAIL ${message}`);
  process.exit(1);
}

/**
 * A short needle matches unrelated bundle text. Search the full URL when it
 * is long enough, and search the api-key only when it is a real token.
 * @param {string} keeperUrl
 */
export function keeperNeedles(keeperUrl) {
  const url = keeperUrl.trim();
  if (url.length < 12) return { url: "", key: "" };
  let key = "";
  try {
    const parsed = new URL(url);
    const raw = parsed.searchParams.get("api-key") || parsed.searchParams.get("apiKey") || "";
    if (/^[A-Za-z0-9_-]{8,}$/.test(raw)) key = raw;
  } catch {
    key = "";
  }
  return { url, key };
}

function isHeliusHost(hostname) {
  const host = hostname.toLowerCase();
  return host === "helius-rpc.com" || host.endsWith(".helius-rpc.com");
}

function isRpcUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (isHeliusHost(parsed.hostname)) return true;
    return SOLANA_RPC_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return /helius-rpc\.com/i.test(trimmed);
  }
}

function walkJson(value, visit) {
  if (Array.isArray(value)) {
    for (const item of value) walkJson(item, visit);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      visit(key, child);
      walkJson(child, visit);
    }
  }
}

/**
 * @param {string} raw
 * @returns {string[]}
 */
export function configJsonProblems(raw) {
  let rpc = /helius-rpc\.com/i.test(raw);
  let heliusKey = /api-key=[A-Za-z0-9_-]{8,}/i.test(raw);
  try {
    const parsed = JSON.parse(raw);
    walkJson(parsed, (key, child) => {
      if (typeof child === "string" && isRpcUrl(child)) rpc = true;
      if (RPC_KEY.test(key) && typeof child === "string" && child.trim()) rpc = true;
      if (/helius/i.test(key) && typeof child === "string" && child.trim().length >= 8) {
        heliusKey = true;
      }
    });
  } catch {
    // Raw text above still flags a URL or key when the file is not JSON.
  }
  const problems = [];
  if (rpc) problems.push("config.json contains an RPC URL");
  if (heliusKey) problems.push("config.json contains a Helius key");
  return problems;
}

const KEEPER_SKIP_UNSET =
  "SKIP HELIUS_RPC_URL: secret not set; keeper secret check skipped; other checks still run.";
const KEEPER_SKIP_SHORT =
  "SKIP HELIUS_RPC_URL: secret not usable; keeper secret check skipped; other checks still run.";
const KEEPER_CI_UNSET =
  "HELIUS_RPC_URL: secret not set; keeper secret check required in CI.";
const KEEPER_CI_SHORT =
  "HELIUS_RPC_URL: secret not usable; keeper secret check required in CI.";

/**
 * CLI warning when the keeper secret cannot be searched.
 * Empty when the value is long enough to search. The text names the variable
 * only: no value, length, or fragment. A short value still yields no needles.
 * @param {string | undefined} raw
 * @returns {string}
 */
export function keeperSecretSkipWarning(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return KEEPER_SKIP_UNSET;
  if (!keeperNeedles(raw).url) return KEEPER_SKIP_SHORT;
  return "";
}

/**
 * CI signal from shouldRunMainnetBundleCheck, without its cluster compare.
 * @param {Record<string, string | undefined>} env
 */
function ciRequiresKeeperSecret(env) {
  return shouldRunMainnetBundleCheck({
    CI: env.CI,
    CF_PAGES: env.CF_PAGES,
    GITHUB_ACTIONS: env.GITHUB_ACTIONS,
    NEXT_PUBLIC_CLUSTER: "mainnet",
  });
}

/**
 * Standard and URL-safe base64, with padding and without. No short needles.
 * @param {string} value
 * @returns {string[]}
 */
function base64Variants(value) {
  const standard = Buffer.from(value, "utf8").toString("base64");
  const url = Buffer.from(value, "utf8").toString("base64url");
  const pad = (encoded) => encoded + "=".repeat((4 - (encoded.length % 4)) % 4);
  const variants = new Set([
    standard,
    standard.replace(/=+$/g, ""),
    url,
    pad(url),
  ]);
  return [...variants].filter((item) => item.length >= 8);
}

/**
 * Case-insensitive hex of the whole value. Digits and A-F only, no quantifiers.
 * @param {string} value
 * @returns {RegExp | null}
 */
function hexPattern(value) {
  const hex = Buffer.from(value, "utf8").toString("hex");
  if (hex.length < 16) return null;
  let source = "";
  for (const ch of hex) {
    if (ch >= "0" && ch <= "9") source += ch;
    else if (ch >= "a" && ch <= "f") source += `[${ch}${ch.toUpperCase()}]`;
    else return null;
  }
  return new RegExp(source);
}

/**
 * Decode well-formed \\uXXXX and %XX sequences. A lone % or a short/invalid
 * sequence is left in place and does not throw.
 * @param {string} text
 */
function decodeObfuscated(text) {
  let current = text;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = current
      .replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === current) return current;
    current = next;
  }
  return current;
}

/**
 * @param {string} text
 * @param {string[]} variants
 * @param {RegExp | null} hex
 */
function encodedIn(text, variants, hex) {
  for (const variant of variants) {
    if (variant && text.includes(variant)) return true;
  }
  return Boolean(hex && text.length >= 16 && hex.test(text));
}

/**
 * Plain text, generated base64/hex forms, or the same forms after \\uXXXX
 * and percent decoding. Decoding does not throw on a broken sequence.
 * @param {string} text
 * @param {string} secret
 * @param {string[]} variants
 * @param {RegExp | null} hex
 */
function textHasSecret(text, secret, variants, hex) {
  if (!secret) return false;
  if (text.includes(secret) || encodedIn(text, variants, hex)) return true;
  const decoded = decodeObfuscated(text);
  if (decoded === text) return false;
  return decoded.includes(secret) || encodedIn(decoded, variants, hex);
}

/**
 * Keeper URL, exported config.json, and window.next version.
 * Messages name files and variables only.
 * @param {string} root
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function checkExportSecrets(root, env = {}) {
  const failures = [];
  const keeper = keeperNeedles(env.HELIUS_RPC_URL ?? "");
  if (keeper.url) {
    const urlVariants = base64Variants(keeper.url);
    const urlHex = hexPattern(keeper.url);
    const keyVariants = keeper.key ? base64Variants(keeper.key) : [];
    const keyHex = keeper.key ? hexPattern(keeper.key) : null;
    const files = [];
    walkText(root, files);
    for (const file of files) {
      let text = "";
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const name = relName(root, file);
      let urlHit = false;
      let keyHit = false;
      try {
        urlHit = textHasSecret(text, keeper.url, urlVariants, urlHex);
        keyHit = Boolean(keeper.key) && textHasSecret(text, keeper.key, keyVariants, keyHex);
      } catch {
        // Invalid encodings must not abort the scan or echo file text.
        continue;
      }
      if (urlHit) failures.push(`${name} contains HELIUS_RPC_URL`);
      if (keyHit) failures.push(`${name} contains HELIUS_RPC_URL key`);
    }
  }

  const configPath = join(root, "config.json");
  if (existsSync(configPath)) {
    failures.push(...configJsonProblems(readFileSync(configPath, "utf8")));
  }

  const jsFiles = [];
  walkText(root, jsFiles);
  for (const file of jsFiles) {
    if (extname(file) !== ".js" && extname(file) !== ".mjs") continue;
    const text = readFileSync(file, "utf8");
    if (publishesNextVersion(text)) {
      failures.push(`${relName(root, file)} publishes the Next.js version through window.next`);
    }
  }
  return failures;
}

function mainnetClientFailures(root) {
  let files;
  try {
    files = walk(root);
  } catch {
    return { files: 0, failures: [`missing client bundle ${root}`], missing: true };
  }
  if (files.length === 0) {
    return { files: 0, failures: ["no client js under " + root], missing: true };
  }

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
  if (!text.includes("6.0.6")) {
    failures.push("APP_VERSION 6.0.6 missing from the client bundle");
  }
  // The header no longer shows a MAINNET badge. Cluster is still inlined above.
  // Audited bug: a default like `e=r.env`. Skip library checks (`!==r.env`,
  // `$.env[key]`), the webpack polyfill `a.env={}`, and `environment`.
  if (/process\.env(?![\w.[])/.test(text)) {
    failures.push("client bundle reads the process.env object");
  }
  if (/(?<![=!<>])=\s*[A-Za-z_$][\w$]*\.env(?![\w.[])/.test(text)) {
    failures.push("client bundle reads a dynamic env object");
  }
  return { files: files.length, failures, missing: false };
}

function main() {
  const warning = keeperSecretSkipWarning(process.env.HELIUS_RPC_URL);
  if (warning && ciRequiresKeeperSecret(process.env)) {
    fail([warning === KEEPER_SKIP_SHORT ? KEEPER_CI_SHORT : KEEPER_CI_UNSET]);
  }
  if (warning) console.warn(warning);
  const client = mainnetClientFailures(STATIC_ROOT);
  if (client.missing) fail(client.failures);
  const failures = [
    ...client.failures,
    ...checkExportSecrets(EXPORT_ROOT, process.env),
  ];
  if (failures.length) fail(failures);
  console.log(`ok mainnet client bundle (${client.files} js files)`);
}

if (invokedDirectly()) main();
