/**
 * GitHub Pages static export cannot include the Jev Route Handler.
 * Stash app/api for the duration of `next build`, then restore.
 * After a successful export, drop the Next.js version from window.next.
 * A CI mainnet build then runs the bundle checker in a separate process.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyPageCsp } from "./page-csp.mjs";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const CHECK_SCRIPT = join(MODULE_DIR, "check-mainnet-bundle.mjs");

const JS_EXT = new Set([".js", ".mjs"]);

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function findMatchingBrace(source, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(inner) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "(") paren += 1;
    else if (c === ")") paren -= 1;
    else if (c === "{") brace += 1;
    else if (c === "}") brace -= 1;
    else if (c === "[") bracket += 1;
    else if (c === "]") bracket -= 1;
    else if (c === "," && paren === 0 && brace === 0 && bracket === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

function isVersionProperty(part) {
  return /^\s*(?:version|["']version["'])\s*(?::|$)/.test(part);
}

function rewriteNextObject(literal) {
  const parts = splitTopLevel(literal.slice(1, -1));
  if (!parts.some(isVersionProperty)) return literal;
  const kept = parts.filter((part) => part.trim() !== "" && !isVersionProperty(part));
  return `{${kept.join(",")}}`;
}

/**
 * Remove only the version property from `window.next = { ... }` assignments.
 * Keeps appDir and every other property. Minified and unminified forms.
 * @param {string} source
 */
export function stripNextVersionSource(source) {
  const re = /window\.next\s*=\s*\{/g;
  let out = "";
  let cursor = 0;
  let match;
  while ((match = re.exec(source)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingBrace(source, open);
    if (close < 0) break;
    out += source.slice(cursor, open);
    out += rewriteNextObject(source.slice(open, close + 1));
    cursor = close + 1;
    re.lastIndex = close + 1;
  }
  out += source.slice(cursor);
  return out;
}

/** @param {string} source */
export function publishesNextVersion(source) {
  const re = /window\.next\s*=\s*\{/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingBrace(source, open);
    if (close < 0) break;
    const parts = splitTopLevel(source.slice(open + 1, close));
    if (parts.some(isVersionProperty)) return true;
    re.lastIndex = close + 1;
  }
  return /window\.next\.version\s*=/.test(source);
}

function walkJs(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) walkJs(path, out);
    else if (JS_EXT.has(extname(name))) out.push(path);
  }
}

/**
 * Rewrite exported client JS under `root`. Does not touch node_modules.
 * @param {string} root
 * @returns {number} files rewritten
 */
export function stripNextVersionInTree(root) {
  const files = [];
  walkJs(root, files);
  let changed = 0;
  for (const file of files) {
    const before = readFileSync(file, "utf8");
    const after = stripNextVersionSource(before);
    if (after !== before) {
      writeFileSync(file, after);
      changed += 1;
    }
  }
  return changed;
}

/**
 * CI when `CI` is non-empty and not "false" or "0", or when Cloudflare Pages
 * or GitHub Actions marks the build. Cluster compare is trimmed and lowercase.
 * @param {Record<string, string | undefined>} env
 */
export function shouldRunMainnetBundleCheck(env) {
  const ci = env.CI ?? "";
  const ciOn = ci !== "" && ci !== "false" && ci !== "0";
  const cloudflare = env.CF_PAGES === "1";
  const actions = env.GITHUB_ACTIONS === "true";
  const cluster = (env.NEXT_PUBLIC_CLUSTER ?? "").trim().toLowerCase();
  return (ciOn || cloudflare || actions) && cluster === "mainnet";
}

/**
 * Copy of the environment for `next build`. The keeper URL stays on the
 * parent process so the checker can still read it.
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string | undefined>}
 */
export function nextBuildEnv(env) {
  const copy = { ...env };
  delete copy.HELIUS_RPC_URL;
  return copy;
}

/**
 * Stash app/api, run `next build`, restore the route handlers, then strip
 * window.next.version. Hash inline scripts into `out/_headers` after the
 * strip and before the bundle checker. The tracked `public/_headers` template
 * is not rewritten. On a CI mainnet build, run the bundle checker after that.
 * A failed build returns its own status and does not run the checker.
 * The checker is a separate process because it imports this module.
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   spawn?: any,
 *   existsSync?: (path: string) => boolean,
 *   renameSync?: (from: string, to: string) => void,
 *   rmSync?: (path: string, options?: { recursive?: boolean, force?: boolean }) => void,
 *   writeFileSync?: (path: string, data: string) => void,
 *   stripNextVersionInTree?: (root: string) => number,
 *   applyPageCsp?: (args: { outDir: string, templatePath: string }) => unknown,
 *   headersTemplate?: string,
 *   onCspSummary?: (summary: { rules: number, longest: number, pages: number, pageRules: number, externalized: number }) => void,
 *   outDir?: string,
 *   apiDir?: string,
 *   bakDir?: string,
 * }} [options]
 * @returns {number}
 */
export function runStaticExport(options = {}) {
  const env = options.env ?? process.env;
  const spawn = options.spawn ?? spawnSync;
  const exists = options.existsSync ?? existsSync;
  const rename = options.renameSync ?? renameSync;
  const remove = options.rmSync ?? rmSync;
  const write = options.writeFileSync ?? writeFileSync;
  const strip = options.stripNextVersionInTree ?? stripNextVersionInTree;
  const outDir = options.outDir ?? "out";
  const api = options.apiDir ?? "app/api";
  const bak = options.bakDir ?? "app/_api_export_stash";

  if (exists(api)) {
    if (exists(bak)) {
      rename(bak, `${bak}_${Date.now()}`);
    }
    rename(api, bak);
  }

  // Drop leftover `next dev` types that still import the stashed Route Handlers.
  for (const stale of [".next/dev/types/app/api", ".next/types/app/api"]) {
    if (exists(stale)) {
      remove(stale, { recursive: true, force: true });
    }
  }

  const result = spawn(
    "npx",
    ["next", "build", "--webpack"],
    { stdio: "inherit", env: nextBuildEnv(env), shell: false },
  );

  if (exists(bak)) {
    rename(bak, api);
  }

  const status = result.status ?? 1;
  if (status !== 0 || !exists(outDir)) {
    return status;
  }

  write(join(outDir, ".nojekyll"), "");
  strip(outDir);

  const applyCsp = options.applyPageCsp ?? applyPageCsp;
  let cspSummary = null;
  try {
    cspSummary = applyCsp({
      outDir,
      templatePath: options.headersTemplate ?? join(MODULE_DIR, "..", "public", "_headers"),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    return 1;
  }
  if (cspSummary && typeof cspSummary === "object") {
    options.onCspSummary?.(cspSummary);
  }

  if (shouldRunMainnetBundleCheck(env)) {
    const check = spawn(
      process.execPath,
      [CHECK_SCRIPT],
      { stdio: "inherit", env, shell: false },
    );
    const checkStatus = check.status ?? 1;
    if (checkStatus !== 0) return checkStatus;
  }

  return 0;
}

function buildStaticExport() {
  const code = runStaticExport({
    onCspSummary(summary) {
      console.log(
        `csp: rules=${summary.rules} longest=${summary.longest} pages=${summary.pages} pageRules=${summary.pageRules} externalized=${summary.externalized}`,
      );
    },
  });
  process.exit(code);
}

if (invokedDirectly()) {
  buildStaticExport();
}
