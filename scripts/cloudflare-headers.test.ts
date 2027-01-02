/**
 * Cloudflare Pages `_headers`. GitHub Pages ignores the file.
 * `public/_headers` is the template. The export writes hashed `out/_headers`
 * and does not rewrite the template. style-src keeps 'unsafe-inline' because
 * Privy, styled-components, Recharts, and the wallet UI inject styles at runtime.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CSP_LINE_LIMIT,
  CSP_RULE_LIMIT,
  applyPageCsp,
  cspHeaderLine,
  cspWithHashes,
  effectiveHeaders,
  extractInlineScripts,
  hashScript,
  pageUrlsFor,
  parseHeaderRules,
  scriptSrcValue,
  templateCsp,
  uniqueHashes,
} from "./page-csp.mjs";
import { runStaticExport } from "./static-export.mjs";

const HEADERS = `/*
  ! Server
  ! X-Powered-By
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https://prestocks.com; font-src 'self' data: https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; child-src https://auth.privy.io; frame-src https://auth.privy.io https://challenges.cloudflare.com; connect-src 'self' https://auth.privy.io https://*.rpc.privy.systems https://*.helius-rpc.com wss://*.helius-rpc.com https://api.predca.app https://api.jup.ag https://prestocks.com https://explorer-api.walletconnect.com; worker-src 'self' blob:; manifest-src 'self'

/.well-known/security.txt
  Content-Type: text/plain; charset=utf-8
`;

const SECURITY_TXT = `Contact: mailto:chris.pazdyk+security@mail.grokbot.com
Expires: 2027-12-31T23:59:59Z
Preferred-Languages: pl, en
Canonical: https://predca.app/.well-known/security.txt
`;

function readRepo(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function sha256(content: string): string {
  return `sha256-${createHash("sha256").update(Buffer.from(content, "utf8")).digest("base64")}`;
}

function cspAt(headers: string, url: string): string {
  const value = effectiveHeaders(headers, url).get("content-security-policy");
  assert.equal(typeof value, "string", url);
  assert.equal(value.split("default-src").length, 2, url);
  const scripts = scriptSrcValue(value);
  assert.ok(scripts, url);
  assert.equal(scripts.includes("'unsafe-inline'"), false, url);
  assert.equal(scripts.includes("'unsafe-eval'"), false, url);
  assert.equal(scripts.includes("'strict-dynamic'"), false, url);
  assert.equal(scripts.includes("'unsafe-hashes'"), false, url);
  assert.equal(scripts.includes("'wasm-unsafe-eval'"), false, url);
  return value;
}

test("public/_headers is the CSP template, not the hashed export", () => {
  const file = readRepo("../public/_headers");
  assert.equal(file, HEADERS);
  assert.match(file, /^\/\*\n/);
  assert.equal(scriptSrcValue(templateCsp(file)), "'self'");
  assert.equal(file.includes("'sha256-"), false);
  for (const line of [
    "! Server",
    "! X-Powered-By",
    "Strict-Transport-Security: max-age=31536000; includeSubDomains",
    "X-Content-Type-Options: nosniff",
    "Referrer-Policy: no-referrer",
    "X-Frame-Options: DENY",
    "Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()",
    "Content-Security-Policy: default-src 'self';",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://prestocks.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "frame-src https://auth.privy.io https://challenges.cloudflare.com",
    "connect-src 'self' https://auth.privy.io",
    "wss://*.helius-rpc.com https://api.predca.app https://api.jup.ag https://prestocks.com https://explorer-api.walletconnect.com",
    "/.well-known/security.txt",
    "Content-Type: text/plain; charset=utf-8",
  ]) {
    assert.equal(file.includes(line), true, line);
  }
  assert.equal(file.includes("https://predca-api.onrender.com"), false);
  const connectSrc = file.slice(file.indexOf("connect-src "), file.indexOf(";", file.indexOf("connect-src ")));
  assert.equal(connectSrc.includes("https://predca-api.onrender.com"), false);
  assert.equal(file.includes("Content-Security-Policy-Report-Only"), false);
});

test("security.txt is one RFC 9116 contact file", () => {
  const file = readRepo("../public/.well-known/security.txt");
  assert.equal(file, SECURITY_TXT);
  assert.equal(file.includes("\r"), false);
  assert.equal(file.endsWith("\n"), true);
  const rows = file.trimEnd().split("\n").map((line) => {
    const colon = line.indexOf(":");
    assert.ok(colon > 0, line);
    return [line.slice(0, colon), line.slice(colon + 1).trim()] as const;
  });
  assert.deepEqual(rows.map((row) => row[0]), ["Contact", "Expires", "Preferred-Languages", "Canonical"]);
  assert.equal(rows[0][1], "mailto:chris.pazdyk+security@mail.grokbot.com");
  assert.equal(rows[2][1], "pl, en");
  assert.equal(rows[3][1], "https://predca.app/.well-known/security.txt");
  const expires = Date.parse(rows[1][1]);
  assert.equal(Number.isNaN(expires), false);
  assert.ok(expires > Date.parse("2027-01-02T00:00:00Z"));
  assert.ok(expires < Date.parse("2028-01-02T00:00:00Z"));
  assert.ok(expires > Date.now());
});

test("inline script hashes follow the HTML parser and ignore external scripts", () => {
  const home = extractInlineScripts("<html><script>alpha</script><script src=\"/a.js\">skip</script><script>beta</script></html>");
  const other = extractInlineScripts("<html><script>alpha</script><script>βeta</script></html>");
  assert.deepEqual(home.scripts.map((script) => script.content), ["alpha", "beta"]);
  assert.deepEqual(other.scripts.map((script) => script.content), ["alpha", "βeta"]);
  assert.equal(hashScript("alpha"), sha256("alpha"));
  assert.equal(hashScript("βeta"), sha256("βeta"));
  assert.notEqual(hashScript(home.scripts[1].content), hashScript(other.scripts[1].content));
  assert.equal(hashScript("skip") === hashScript("beta"), false);
  const crlf = extractInlineScripts("<script>one\r\ntwo\rthree</script>");
  assert.equal(crlf.scripts[0]?.content, "one\ntwo\nthree");
  assert.equal(hashScript(crlf.scripts[0].content), sha256("one\ntwo\nthree"));
  const typed = extractInlineScripts("<SCRIPT type=\"text/javascript\">typed</SCRIPT>");
  assert.equal(typed.scripts[0]?.content, "typed");
  const quoted = extractInlineScripts("<script src='https://cdn.example/app.js'>nope</script><script src=\"/self.js\"></script>");
  assert.equal(quoted.scripts.length, 0);
  const json = extractInlineScripts('<script type="application/json">{"a":1}</script>');
  assert.equal(json.scripts[0]?.content, '{"a":1}');
  assert.equal(json.scripts[0]?.kind, "data");
});

test("page paths cover the export, and identical pages reuse the 404 policy", () => {
  assert.deepEqual(pageUrlsFor("index.html"), ["/"]);
  assert.deepEqual(pageUrlsFor("404.html"), []);
  assert.deepEqual(pageUrlsFor("historia/index.html"), ["/historia/"]);
  assert.deepEqual(pageUrlsFor("404/index.html"), ["/404", "/404/"]);
  assert.deepEqual(pageUrlsFor("_not-found/index.html"), ["/_not-found/"]);
  assert.deepEqual(pageUrlsFor("extra.html"), ["/extra.html"]);

  const root = mkdtempSync(join(tmpdir(), "predca-headers-"));
  const outDir = join(root, "out");
  const publicDir = join(root, "public");
  mkdirSync(join(publicDir, ".well-known"), { recursive: true });
  const templatePath = join(publicDir, "_headers");
  const beforeTemplate = readRepo("../public/_headers");
  writeFileSync(templatePath, beforeTemplate);
  writeFileSync(join(publicDir, ".well-known", "security.txt"), SECURITY_TXT);
  const pages: Record<string, string | Buffer> = {
    "404.html": "<script>missing</script><script src=\"/app.js\">EXTERNAL</script>",
    "index.html": "<script>home</script>",
    "historia/index.html": "<script>zażółć</script>",
    "history/index.html": "<script>missing</script><script src=\"/app.js\">EXTERNAL</script>",
    "404/index.html": "<script>numbered</script>",
    "_not-found/index.html": "<script>missing</script>",
    "settings/index.html": Buffer.from("<script>line\r\ntwo</script>", "utf8"),
    "extra.html": "<script src=\"/vendor.js\">SHOULD-NOT-HASH</script><script>kept</script>",
  };
  try {
    for (const [rel, body] of Object.entries(pages)) {
      const path = join(outDir, rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
    const summary = applyPageCsp({ outDir, templatePath });
    assert.equal(readFileSync(templatePath, "utf8"), beforeTemplate);
    assert.equal(readRepo("../public/_headers"), beforeTemplate);
    assert.deepEqual(readFileSync(join(outDir, "settings/index.html")), pages["settings/index.html"]);
    assert.equal(readFileSync(join(outDir, "index.html"), "utf8"), pages["index.html"]);
    const headers = readFileSync(join(outDir, "_headers"), "utf8");
    const rules = parseHeaderRules(headers);
    assert.equal(rules.length, summary.rules);
    assert.ok(summary.rules <= CSP_RULE_LIMIT);
    assert.ok(summary.longest <= CSP_LINE_LIMIT);
    assert.equal(summary.externalized, 0);
    assert.equal(rules[0]?.path, "/*");
    assert.equal(rules.some((rule) => rule.path === "/.well-known/security.txt"), true);
    assert.equal(rules.some((rule) => rule.path === "/history/"), false);
    assert.equal(rules.some((rule) => rule.path === "/_not-found/"), false);
    const security = rules.find((rule) => rule.path === "/.well-known/security.txt");
    assert.deepEqual(security?.headers, ["  Content-Type: text/plain; charset=utf-8"]);
    const global = cspAt(headers, "/does-not-exist");
    assert.equal(global.includes(`'${sha256("missing")}'`), true);
    assert.equal(global.includes(`'${sha256("EXTERNAL")}'`), false);
    assert.equal(global.includes(`'${sha256("home")}'`), false);
    assert.match(global, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/);
    assert.match(global, /connect-src 'self' https:\/\/auth\.privy\.io https:\/\/\*\.rpc\.privy\.systems https:\/\/\*\.helius-rpc\.com wss:\/\/\*\.helius-rpc\.com https:\/\/api\.predca\.app https:\/\/api\.jup\.ag https:\/\/prestocks\.com https:\/\/explorer-api\.walletconnect\.com/);
    assert.equal(cspAt(headers, "/_next/static/chunks/app.js"), global);
    assert.equal(cspAt(headers, "/history/"), global);
    const home = cspAt(headers, "/");
    assert.notEqual(home, global);
    assert.equal(home.includes(`'${sha256("home")}'`), true);
    assert.equal(home.includes(`'${sha256("missing")}'`), false);
    const homeRule = rules.find((rule) => rule.path === "/");
    assert.equal(homeRule?.headers[0], "  ! Content-Security-Policy");
    assert.equal(headers.indexOf("\n/\n"), headers.lastIndexOf("\n/\n"));
    assert.ok(headers.indexOf("\n/\n") > headers.indexOf("/*"));
    const historia = cspAt(headers, "/historia/");
    assert.equal(historia.includes(`'${sha256("zażółć")}'`), true);
    assert.notEqual(historia, home);
    assert.equal(cspAt(headers, "/404"), cspAt(headers, "/404/"));
    assert.equal(cspAt(headers, "/404").includes(`'${sha256("numbered")}'`), true);
    const extra = cspAt(headers, "/extra.html");
    assert.equal(extra.includes(`'${sha256("kept")}'`), true);
    assert.equal(extra.includes(`'${sha256("SHOULD-NOT-HASH")}'`), false);
    const settings = cspAt(headers, "/settings/");
    assert.equal(settings.includes(`'${sha256("line\ntwo")}'`), true);
    for (const rule of rules) {
      if (rule.path === "/*" || rule.path === "/.well-known/security.txt") continue;
      assert.equal(rule.headers[0], "  ! Content-Security-Policy");
      const value = effectiveHeaders(headers, rule.path).get("content-security-policy") ?? "";
      assert.equal(value.split("default-src").length, 2, rule.path);
    }
    assert.equal(headers.includes("Content-Security-Policy-Report-Only"), false);
    assert.equal(readFileSync(join(outDir, ".well-known", "security.txt"), "utf8"), SECURITY_TXT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hashes keep other script hosts and do not strip style-src unsafe-inline", () => {
  const base = "default-src 'self'; script-src 'self' https://cdn.example 'unsafe-inline'; style-src 'self' 'unsafe-inline'";
  const next = cspWithHashes(base, [hashScript("a")]);
  assert.equal(scriptSrcValue(next), `'self' https://cdn.example '${hashScript("a")}'`);
  assert.match(next, /style-src 'self' 'unsafe-inline'/);
});

test("an over-long CSP externalizes inline scripts and stays within Cloudflare limits", () => {
  const root = mkdtempSync(join(tmpdir(), "predca-csp-limit-"));
  const outDir = join(root, "out");
  mkdirSync(outDir);
  const base = templateCsp(HEADERS);
  const shorts = ["s0", "s1", "s2"];
  const longs: string[] = [];
  while (longs.length < 80) {
    const hashes = uniqueHashes([...shorts, ...longs].map((content) => hashScript(content)));
    if (longs.length > 5 && cspHeaderLine(cspWithHashes(base, hashes)).length > CSP_LINE_LIMIT) break;
    longs.push(`L${longs.length}${"X".repeat(40)}`);
  }
  assert.ok(cspHeaderLine(cspWithHashes(base, uniqueHashes([...shorts, ...longs].map((content) => hashScript(content))))).length > CSP_LINE_LIMIT);
  const html = [...shorts, ...longs].map((content) => `<script>${content}</script>`).join("");
  writeFileSync(join(outDir, "404.html"), "<script>missing</script>");
  writeFileSync(join(outDir, "index.html"), html);
  try {
    const summary = applyPageCsp({ outDir, templatePath: fileURLToPath(new URL("../public/_headers", import.meta.url)) });
    assert.ok(summary.externalized > 0);
    assert.ok(summary.longest <= CSP_LINE_LIMIT);
    assert.ok(summary.rules <= CSP_RULE_LIMIT);
    const built = readFileSync(join(outDir, "index.html"), "utf8");
    for (const content of shorts) assert.match(built, new RegExp(`<script>${content}</script>`));
    assert.match(built, /<script src="\/_next\/static\/csp\/[a-f0-9]+\.js"><\/script>/);
    assert.equal(built.includes(" async"), false);
    assert.equal(built.includes(" defer"), false);
    assert.equal(built.includes('type="module"'), false);
    const tags = [...built.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.equal(tags.length, shorts.length + longs.length);
    tags.forEach((tag, index) => {
      const src = /src="([^"]+)"/.exec(tag[1] ?? "");
      const expected = index < shorts.length ? shorts[index] : longs[index - shorts.length];
      if (src) {
        const file = join(outDir, src[1].replace(/^\//, ""));
        assert.equal(readFileSync(file, "utf8"), expected);
        assert.equal(tag[2], "");
      } else {
        assert.equal(tag[2], expected);
      }
    });
    const headers = readFileSync(join(outDir, "_headers"), "utf8");
    const home = cspAt(headers, "/");
    for (const content of shorts) assert.equal(home.includes(`'${sha256(content)}'`), true);
    for (const line of headers.split("\n")) assert.ok(line.length <= CSP_LINE_LIMIT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a CSP that still exceeds the line limit fails before writing headers", () => {
  const root = mkdtempSync(join(tmpdir(), "predca-csp-fail-"));
  const outDir = join(root, "out");
  mkdirSync(outDir);
  const pad = " https://cdn.example".repeat(140);
  const template = `/*\n  Content-Security-Policy: default-src 'self'; script-src 'self'${pad}; style-src 'self'\n`;
  const templatePath = join(root, "_headers");
  writeFileSync(templatePath, template);
  const html = "<script>only</script>";
  writeFileSync(join(outDir, "404.html"), html);
  try {
    assert.throws(() => applyPageCsp({ outDir, templatePath }), /2000/);
    assert.equal(existsSync(join(outDir, "_headers")), false);
    assert.equal(readFileSync(join(outDir, "404.html"), "utf8"), html);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("more than 100 header rules fails the build", () => {
  const root = mkdtempSync(join(tmpdir(), "predca-csp-rules-"));
  const outDir = join(root, "out");
  mkdirSync(outDir);
  const templatePath = join(root, "_headers");
  writeFileSync(templatePath, "/*\n  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'\n");
  writeFileSync(join(outDir, "404.html"), "<script>missing</script>");
  for (let i = 0; i < CSP_RULE_LIMIT; i += 1) {
    writeFileSync(join(outDir, `p${i}.html`), `<script>page-${i}</script>`);
  }
  try {
    assert.throws(() => applyPageCsp({ outDir, templatePath }), /100/);
    assert.equal(existsSync(join(outDir, "_headers")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runStaticExport hashes out/_headers after next build and before the checker", () => {
  const root = mkdtempSync(join(tmpdir(), "predca-export-"));
  const outDir = join(root, "out");
  mkdirSync(outDir);
  const templatePath = join(root, "_headers");
  writeFileSync(templatePath, HEADERS);
  const repoBefore = readRepo("../public/_headers");
  const calls: string[] = [];
  try {
    const status = runStaticExport({
      outDir,
      headersTemplate: templatePath,
      env: { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet", PATH: process.env.PATH },
      existsSync: (path: string) => path === outDir,
      spawn: (_command: string, args: string[]) => {
        const check = args[0]?.includes("check-mainnet-bundle.mjs") === true;
        calls.push(check ? "check" : "next");
        if (!check) {
          writeFileSync(join(outDir, "404.html"), "<script>not-found</script>");
          writeFileSync(join(outDir, "index.html"), "<script>home</script>");
        } else {
          assert.equal(existsSync(join(outDir, "_headers")), true);
        }
        return { status: 0 };
      },
      stripNextVersionInTree: () => {
        calls.push("strip");
        return 0;
      },
    });
    assert.equal(status, 0);
    assert.deepEqual(calls, ["next", "strip", "check"]);
    const headers = readFileSync(join(outDir, "_headers"), "utf8");
    assert.equal(cspAt(headers, "/does-not-exist").includes(`'${sha256("not-found")}'`), true);
    assert.equal(cspAt(headers, "/").includes(`'${sha256("home")}'`), true);
    assert.equal(readFileSync(templatePath, "utf8"), HEADERS);
    assert.equal(readRepo("../public/_headers"), repoBefore);
    assert.equal(readFileSync(join(outDir, "index.html"), "utf8"), "<script>home</script>");

    const failedCalls: string[] = [];
    const failedDir = join(root, "failed");
    mkdirSync(failedDir);
    const failed = runStaticExport({
      outDir: failedDir,
      headersTemplate: templatePath,
      env: { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet" },
      existsSync: (path: string) => path === failedDir,
      spawn: () => {
        failedCalls.push("next");
        return { status: 2 };
      },
      stripNextVersionInTree: () => {
        failedCalls.push("strip");
        return 0;
      },
    });
    assert.equal(failed, 2);
    assert.deepEqual(failedCalls, ["next"]);
    assert.equal(existsSync(join(failedDir, "_headers")), false);

    const missingCalls: string[] = [];
    const missingDir = join(root, "missing");
    mkdirSync(missingDir);
    const missing = runStaticExport({
      outDir: missingDir,
      headersTemplate: templatePath,
      env: { CI: "", NEXT_PUBLIC_CLUSTER: "devnet" },
      existsSync: (path: string) => path === missingDir,
      spawn: () => {
        missingCalls.push("next");
        writeFileSync(join(missingDir, "index.html"), "<script>home</script>");
        return { status: 0 };
      },
      stripNextVersionInTree: () => {
        missingCalls.push("strip");
        return 0;
      },
    });
    assert.equal(missing, 1);
    assert.deepEqual(missingCalls, ["next", "strip"]);
    assert.equal(existsSync(join(missingDir, "_headers")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

if (process.env.OUT_HEADERS_AUDIT === "1") {
  test("built out/_headers matches every exported HTML file", () => {
    const outDir = fileURLToPath(new URL("../out/", import.meta.url));
    const headers = readFileSync(join(outDir, "_headers"), "utf8");
    const rules = parseHeaderRules(headers);
    const longest = headers.split("\n").reduce((max, line) => Math.max(max, line.length), 0);
    assert.ok(rules.length <= CSP_RULE_LIMIT);
    assert.ok(longest <= CSP_LINE_LIMIT);
    assert.equal(rules[0]?.path, "/*");
    const security = readFileSync(join(outDir, ".well-known", "security.txt"));
    assert.deepEqual(security, readFileSync(fileURLToPath(new URL("../public/.well-known/security.txt", import.meta.url))));
    assert.equal(
      rules.some(
        (rule) =>
          rule.path === "/.well-known/security.txt" &&
          rule.headers.some((line) => line.includes("Content-Type: text/plain; charset=utf-8")),
      ),
      true,
    );
    const htmlRels: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".html")) htmlRels.push(relative(outDir, path).split(sep).join("/"));
      }
    };
    walk(outDir);
    assert.ok(htmlRels.includes("404.html"));
    const missing = extractInlineScripts(readFileSync(join(outDir, "404.html"), "utf8"));
    const global = cspAt(headers, "/this-url-is-not-a-page");
    for (const script of missing.scripts) {
      assert.equal(global.includes(`'${hashScript(script.content)}'`), true);
    }
    for (const rel of htmlRels) {
      const extracted = extractInlineScripts(readFileSync(join(outDir, rel), "utf8"));
      const urls = rel === "404.html" ? ["/this-url-is-not-a-page", "/404.html"] : pageUrlsFor(rel);
      for (const url of urls) {
        const policy = cspAt(headers, url);
        for (const script of extracted.scripts) {
          assert.equal(policy.includes(`'${hashScript(script.content)}'`), true, `${rel} ${url}`);
        }
        assert.match(policy, /style-src 'self' 'unsafe-inline'/);
        assert.match(policy, /https:\/\/api\.predca\.app/);
        assert.match(policy, /https:\/\/api\.jup\.ag/);
      }
    }
    console.log(`csp-audit rules=${rules.length} longest=${longest} pages=${htmlRels.length}`);
  });
}
