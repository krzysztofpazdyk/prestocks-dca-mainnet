/**
 * Cloudflare Pages `_headers`. GitHub Pages ignores the file.
 * `next build` copies `public/` onto `out/`, including `out/_headers`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const HEADERS = `/*
  ! Server
  ! X-Powered-By
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https://prestocks.com; font-src 'self' data: https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; child-src https://auth.privy.io; frame-src https://auth.privy.io https://challenges.cloudflare.com; connect-src 'self' https://auth.privy.io https://*.rpc.privy.systems https://*.helius-rpc.com wss://*.helius-rpc.com https://api.predca.app https://api.jup.ag https://prestocks.com https://explorer-api.walletconnect.com; worker-src 'self' blob:; manifest-src 'self'
`;

test("public/_headers is the file the export writes to out/_headers", () => {
  const file = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.equal(file, HEADERS);
  assert.match(file, /^\/\*\n/);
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
  ]) {
    assert.equal(file.includes(line), true, line);
  }
  assert.equal(file.includes("https://predca-api.onrender.com"), false);
  const connectSrc = file.slice(file.indexOf("connect-src "), file.indexOf(";", file.indexOf("connect-src ")));
  assert.equal(connectSrc.includes("https://predca-api.onrender.com"), false);
});
