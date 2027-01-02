/**
 * Per-page CSP hashes for the static export.
 * `public/_headers` stays the template. This writes `out/_headers` only.
 * Inline scripts are hashed as the HTML parser sees them (CRLF/CR become LF).
 * No nonces, report-only mode, or extra script keywords: the site has no
 * Pages Functions, and runtime styles still need style-src 'unsafe-inline'.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const CSP_LINE_LIMIT = 2000;
export const CSP_RULE_LIMIT = 100;

const BANNED_SCRIPT_SRC = [
  "'unsafe-inline'",
  "'unsafe-eval'",
  "'unsafe-hashes'",
  "'strict-dynamic'",
  "'wasm-unsafe-eval'",
];

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export function defaultHeadersTemplate() {
  return join(MODULE_DIR, "..", "public", "_headers");
}

/** HTML preprocessing: CRLF and lone CR become LF before tokenization. */
export function normalizeHtmlNewlines(text) {
  return text.replace(/\r\n?/g, "\n");
}

function hasSrcAttribute(attr) {
  return /(?:^|\s)src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(attr);
}

/** Classic scripts can move to a same-origin file. JSON blocks and modules stay inline. */
function scriptKind(attr) {
  const match = attr.match(/(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  if (!match) return "classic";
  const type = (match[1] ?? match[2] ?? match[3] ?? "").trim().toLowerCase();
  if (
    type === "" ||
    type === "text/javascript" ||
    type === "application/javascript" ||
    type === "text/ecmascript" ||
    type === "application/ecmascript"
  ) {
    return "classic";
  }
  if (type === "module") return "module";
  return "data";
}

/**
 * Inline script bodies in document order. External scripts (a src attribute)
 * are omitted. Offsets refer to the newline-normalized document.
 * @param {string} html
 * @returns {{ html: string, scripts: { content: string, start: number, end: number, kind: string }[] }}
 */
export function extractInlineScripts(html) {
  const text = normalizeHtmlNewlines(html);
  const lower = text.toLowerCase();
  const scripts = [];
  let cursor = 0;
  while (cursor < text.length) {
    const open = lower.indexOf("<script", cursor);
    if (open < 0) break;
    const boundary = text[open + 7];
    if (boundary !== undefined && !/[\s>/]/.test(boundary)) {
      cursor = open + 7;
      continue;
    }
    let endOfOpen = open + 7;
    let quote = null;
    while (endOfOpen < text.length) {
      const char = text[endOfOpen];
      if (quote) {
        if (char === quote) quote = null;
        endOfOpen += 1;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        endOfOpen += 1;
        continue;
      }
      if (char === ">") {
        endOfOpen += 1;
        break;
      }
      endOfOpen += 1;
    }
    if (endOfOpen >= text.length && text[endOfOpen - 1] !== ">") {
      throw new Error("unclosed <script> tag");
    }
    const rawAttr = text.slice(open + 7, endOfOpen - 1);
    const selfClosing = /\/\s*$/.test(rawAttr);
    if (selfClosing) {
      cursor = endOfOpen;
      continue;
    }
    const close = lower.indexOf("</script", endOfOpen);
    if (close < 0) throw new Error("unclosed <script> element");
    let afterClose = close + "</script".length;
    while (afterClose < text.length && /\s/.test(text[afterClose])) afterClose += 1;
    if (text[afterClose] !== ">") throw new Error("malformed </script> tag");
    const end = afterClose + 1;
    if (!hasSrcAttribute(rawAttr)) {
      scripts.push({
        content: text.slice(endOfOpen, close),
        start: open,
        end,
        kind: scriptKind(rawAttr),
      });
    }
    cursor = end;
  }
  return { html: text, scripts };
}

/** CSP hash token without the surrounding quotes. */
export function hashScript(content) {
  const digest = createHash("sha256").update(Buffer.from(content, "utf8")).digest("base64");
  return `sha256-${digest}`;
}

export function uniqueHashes(hashes) {
  const seen = new Set();
  const out = [];
  for (const hash of hashes) {
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push(hash);
  }
  return out;
}

function hashKey(hashes) {
  return [...hashes].sort().join(" ");
}

/**
 * Canonical response paths for one exported HTML file.
 * `404.html` is the unknown-URL document, so its hashes live on the global rule.
 * `trailingSlash: true`, plus `/404` because that path is not the unknown-URL file.
 * @param {string} relPosix
 * @returns {string[]}
 */
export function pageUrlsFor(relPosix) {
  const rel = relPosix.split(sep).join("/");
  if (rel === "404.html") return [];
  if (rel === "index.html") return ["/"];
  if (rel.endsWith("/index.html")) {
    const dir = rel.slice(0, -"/index.html".length);
    if (dir === "404") return ["/404", "/404/"];
    return [`/${dir}/`];
  }
  if (rel.endsWith(".html")) return [`/${rel}`];
  return [];
}

/**
 * @param {string} text
 * @returns {{ path: string, headers: string[] }[]}
 */
export function parseHeaderRules(text) {
  /** @type {{ path: string, headers: string[] }[]} */
  const rules = [];
  /** @type {{ path: string, headers: string[] } | null} */
  let current = null;
  for (const line of normalizeHtmlNewlines(text).split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (line.startsWith(" ") || line.startsWith("\t")) {
      if (!current) throw new Error("_headers line is outside a rule");
      current.headers.push(line);
      continue;
    }
    current = { path: line.trim(), headers: [] };
    rules.push(current);
  }
  return rules;
}

function isCspHeaderLine(line) {
  return /^\s*Content-Security-Policy\s*:/i.test(line) && !/^\s*!/.test(line);
}

export function templateCsp(template) {
  const global = parseHeaderRules(template).find((rule) => rule.path === "/*");
  if (!global) throw new Error("public/_headers is missing the /* rule");
  const line = global.headers.find(isCspHeaderLine);
  if (!line) throw new Error("public/_headers /* rule is missing Content-Security-Policy");
  const colon = line.indexOf(":");
  return line.slice(colon + 1).trim();
}

export function scriptSrcValue(csp) {
  const match = csp.match(/(?:^|;)\s*script-src\s+([^;]*)/);
  return match ? match[1].trim() : null;
}

export function cspWithHashes(baseCsp, hashes) {
  for (const hash of hashes) {
    if (!/^sha256-[A-Za-z0-9+/]+=*$/.test(hash)) throw new Error("bad script hash");
  }
  const current = scriptSrcValue(baseCsp);
  if (current == null) throw new Error("CSP is missing script-src");
  const kept = current.split(/\s+/).filter((token) => {
    if (!token) return false;
    if (BANNED_SCRIPT_SRC.includes(token)) return false;
    if (token.startsWith("'sha256-") || token.startsWith("'nonce-") || token.startsWith("nonce-")) return false;
    return true;
  });
  if (!kept.includes("'self'")) kept.unshift("'self'");
  const tokens = [...kept, ...hashes.map((hash) => `'${hash}'`)].join(" ");
  const next = baseCsp.replace(/(^|;\s*)script-src\s+[^;]*/, `$1script-src ${tokens}`);
  const value = scriptSrcValue(next);
  if (!value) throw new Error("CSP is missing script-src");
  for (const banned of BANNED_SCRIPT_SRC) {
    if (value.includes(banned)) throw new Error(`script-src contains ${banned}`);
  }
  if (/(?:^|\s)nonce-/.test(value) || value.includes("'nonce-")) {
    throw new Error("script-src contains a nonce");
  }
  return next;
}

export function cspHeaderLine(csp, indent = "  ") {
  return `${indent}Content-Security-Policy: ${csp}`;
}

function listHtml(outDir) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const path = join(dir, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else if (name.endsWith(".html")) found.push(relative(outDir, path).split(sep).join("/"));
    }
  };
  walk(outDir);
  found.sort();
  return found;
}

function assetPrefix(html) {
  const match = html.match(/(?:src|href)="([^"]*)\/_next\//i);
  return match ? match[1] : "";
}

function fileId(content) {
  return createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
}

/**
 * Drop the longest inline scripts until the CSP line fits.
 * Replacements stay in the original positions and run as classic scripts.
 * @param {string} html
 * @param {{ content: string, start: number, end: number, kind: string }[]} scripts
 * @param {string} baseCsp
 */
function externalizeUntilFit(html, scripts, baseCsp) {
  const dropped = new Set();
  const prefix = assetPrefix(html);
  const lineFor = (kept) => cspHeaderLine(cspWithHashes(baseCsp, uniqueHashes(kept.map((script) => hashScript(script.content)))));
  while (lineFor(scripts.filter((_, index) => !dropped.has(index))).length > CSP_LINE_LIMIT) {
    let choice = -1;
    let size = -1;
    for (let index = 0; index < scripts.length; index += 1) {
      if (dropped.has(index) || scripts[index].kind !== "classic") continue;
      const length = scripts[index].content.length;
      if (length >= size) {
        size = length;
        choice = index;
      }
    }
    if (choice < 0) break;
    dropped.add(choice);
  }
  if (dropped.size === 0) {
    return {
      html,
      hashes: uniqueHashes(scripts.map((script) => hashScript(script.content))),
      files: [],
      replaced: 0,
    };
  }
  const files = [];
  let next = html;
  const order = [...dropped].sort((a, b) => scripts[b].start - scripts[a].start);
  for (const index of order) {
    const script = scripts[index];
    const name = `${fileId(script.content)}.js`;
    files.push({ name, content: script.content });
    const src = `${prefix}/_next/static/csp/${name}`;
    const tag = `<script src="${src}"></script>`;
    next = next.slice(0, script.start) + tag + next.slice(script.end);
  }
  const again = extractInlineScripts(next);
  return {
    html: again.html,
    hashes: uniqueHashes(again.scripts.map((script) => hashScript(script.content))),
    files,
    replaced: dropped.size,
  };
}

function renderHeaders(template, baseCsp, pages) {
  const rules = parseHeaderRules(template);
  const notFound = pages.find((page) => page.rel === "404.html");
  if (!notFound) throw new Error("missing out/404.html");
  const globalHashes = uniqueHashes(notFound.hashes);
  const globalKey = hashKey(globalHashes);
  const chunks = [];
  for (const rule of rules) {
    const lines = [rule.path];
    for (const header of rule.headers) {
      if (rule.path === "/*" && isCspHeaderLine(header)) {
        const indent = header.match(/^\s*/)?.[0] ?? "  ";
        lines.push(cspHeaderLine(cspWithHashes(baseCsp, globalHashes), indent));
      } else {
        lines.push(header);
      }
    }
    chunks.push(lines.join("\n"));
  }
  const extras = [];
  for (const page of pages) {
    if (page.rel === "404.html") continue;
    const hashes = uniqueHashes(page.hashes);
    if (hashKey(hashes) === globalKey) continue;
    const csp = cspWithHashes(baseCsp, hashes);
    for (const url of page.urls) extras.push({ url, csp });
  }
  extras.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  for (const extra of extras) {
    chunks.push(
      [extra.url, "  ! Content-Security-Policy", `  Content-Security-Policy: ${extra.csp}`].join("\n"),
    );
  }
  return { text: `${chunks.join("\n\n")}\n`, pageRules: extras.length };
}

function assertWithinLimits(text) {
  const rules = parseHeaderRules(text);
  if (rules.length > CSP_RULE_LIMIT) {
    throw new Error(`_headers has ${rules.length} rules; the limit is ${CSP_RULE_LIMIT}`);
  }
  for (const line of text.split("\n")) {
    if (line.length > CSP_LINE_LIMIT) {
      throw new Error(`_headers line is ${line.length} characters; the limit is ${CSP_LINE_LIMIT}`);
    }
  }
  return rules.length;
}

/**
 * Read the template and the exported HTML, then write `out/_headers`.
 * HTML changes only when a page's CSP line would exceed Cloudflare's limit.
 * @param {{ outDir: string, templatePath?: string }} options
 */
export function applyPageCsp(options) {
  const outDir = options.outDir;
  const templatePath = options.templatePath ?? defaultHeadersTemplate();
  const template = normalizeHtmlNewlines(readFileSync(templatePath, "utf8"));
  const baseCsp = templateCsp(template);
  const rels = listHtml(outDir);
  if (!rels.includes("404.html")) throw new Error("missing out/404.html");

  const pendingHtml = [];
  const pendingFiles = new Map();
  let externalized = 0;
  const pages = [];
  for (const rel of rels) {
    const original = readFileSync(join(outDir, rel), "utf8");
    const extracted = extractInlineScripts(original);
    let planned = externalizeUntilFit(extracted.html, extracted.scripts, baseCsp);
    const line = cspHeaderLine(cspWithHashes(baseCsp, planned.hashes));
    if (line.length > CSP_LINE_LIMIT) {
      throw new Error(
        `CSP line for ${rel} is ${line.length} characters after externalizing inline scripts; the limit is ${CSP_LINE_LIMIT}`,
      );
    }
    if (planned.replaced > 0 && planned.html !== extracted.html) {
      pendingHtml.push({ rel, html: planned.html });
      externalized += planned.replaced;
      for (const file of planned.files) pendingFiles.set(file.name, file.content);
    }
    pages.push({ rel, urls: pageUrlsFor(rel), hashes: planned.hashes });
  }

  const claimed = new Map();
  for (const page of pages) {
    for (const url of page.urls) {
      const previous = claimed.get(url);
      if (previous) throw new Error(`two HTML files map to ${url}: ${previous} and ${page.rel}`);
      claimed.set(url, page.rel);
    }
  }

  const rendered = renderHeaders(template, baseCsp, pages);
  const rules = assertWithinLimits(rendered.text);
  const longest = rendered.text.split("\n").reduce((max, line) => Math.max(max, line.length), 0);

  if (pendingFiles.size > 0) {
    const dir = join(outDir, "_next", "static", "csp");
    mkdirSync(dir, { recursive: true });
    for (const [name, content] of pendingFiles) writeFileSync(join(dir, name), content);
  }
  for (const file of pendingHtml) writeFileSync(join(outDir, file.rel), file.html);
  writeFileSync(join(outDir, "_headers"), rendered.text);
  const securitySrc = join(dirname(templatePath), ".well-known", "security.txt");
  if (existsSync(securitySrc)) {
    const destDir = join(outDir, ".well-known");
    mkdirSync(destDir, { recursive: true });
    writeFileSync(join(destDir, "security.txt"), readFileSync(securitySrc));
  }

  return {
    rules,
    longest,
    pages: pages.length,
    pageRules: rendered.pageRules,
    externalized,
  };
}

function headerParts(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith("!")) return { detach: true, name: trimmed.slice(1).trim().toLowerCase(), value: "" };
  const colon = trimmed.indexOf(":");
  if (colon < 0) throw new Error(`_headers entry is missing a colon: ${trimmed}`);
  return {
    detach: false,
    name: trimmed.slice(0, colon).trim().toLowerCase(),
    value: trimmed.slice(colon + 1).trim(),
  };
}

/** Cloudflare applies every matching rule. A later `!` detaches one header. */
export function pathMatches(pattern, requestPath) {
  const body = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${body}$`).test(requestPath);
}

/**
 * Headers left on one response path. Duplicate names are joined with a comma
 * unless a later matching rule detaches the name first.
 * @param {string} text
 * @param {string} requestPath
 */
export function effectiveHeaders(text, requestPath) {
  const headers = new Map();
  for (const rule of parseHeaderRules(text)) {
    if (!pathMatches(rule.path, requestPath)) continue;
    for (const line of rule.headers) {
      const part = headerParts(line);
      if (part.detach) {
        headers.delete(part.name);
        continue;
      }
      const previous = headers.get(part.name);
      headers.set(part.name, previous ? `${previous}, ${part.value}` : part.value);
    }
  }
  return headers;
}
