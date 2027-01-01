/**
 * GitHub Pages static export cannot include the Jev Route Handler.
 * Stash app/api for the duration of `next build`, then restore.
 * After a successful export, drop the Next.js version from window.next.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

function buildStaticExport() {
  const api = "app/api";
  const bak = "app/_api_export_stash";

  if (existsSync(api)) {
    if (existsSync(bak)) {
      renameSync(bak, `${bak}_${Date.now()}`);
    }
    renameSync(api, bak);
  }

  // Drop leftover `next dev` types that still import the stashed Route Handlers.
  for (const stale of [".next/dev/types/app/api", ".next/types/app/api"]) {
    if (existsSync(stale)) {
      rmSync(stale, { recursive: true, force: true });
    }
  }

  const result = spawnSync(
    "npx",
    ["next", "build", "--webpack"],
    { stdio: "inherit", env: process.env, shell: false },
  );

  if (existsSync(bak)) {
    renameSync(bak, api);
  }

  if (result.status === 0 && existsSync("out")) {
    writeFileSync("out/.nojekyll", "");
    stripNextVersionInTree("out");
  }

  process.exit(result.status ?? 1);
}

if (invokedDirectly()) {
  buildStaticExport();
}
