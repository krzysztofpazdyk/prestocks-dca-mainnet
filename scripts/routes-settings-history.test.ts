/**
 * /settings and /history are the pages. The old Polish paths redirect.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withBasePath } from "../lib/base-path";

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("settings and history render the views", () => {
  const settings = source("../app/settings/page.tsx");
  const history = source("../app/history/page.tsx");
  assert.match(settings, /SettingsView/);
  assert.match(history, /HistoryView/);
  assert.doesNotMatch(settings, /use client/);
  assert.doesNotMatch(history, /use client/);
});

test("the old paths redirect on the client and keep basePath", () => {
  const ustawienia = source("../app/ustawienia/page.tsx");
  const historia = source("../app/historia/page.tsx");
  const nav = source("../components/Nav.tsx");
  assert.match(ustawienia, /"use client"/);
  assert.match(historia, /"use client"/);
  assert.match(ustawienia, /withBasePath\("\/settings"\)/);
  assert.match(historia, /withBasePath\("\/history"\)/);
  assert.match(ustawienia, /window\.location\.replace/);
  assert.match(historia, /window\.location\.replace/);
  assert.match(nav, /href: "\/settings"/);
  assert.match(nav, /href: "\/history"/);
  assert.equal(nav.includes('href: "/ustawienia"'), false);
  assert.equal(nav.includes('href: "/historia"'), false);

  const previous = process.env.NEXT_PUBLIC_BASE_PATH;
  try {
    process.env.NEXT_PUBLIC_BASE_PATH = "/prestocks-dca-mainnet";
    assert.equal(withBasePath("/settings"), "/prestocks-dca-mainnet/settings/");
    assert.equal(withBasePath("/history"), "/prestocks-dca-mainnet/history/");
    process.env.NEXT_PUBLIC_BASE_PATH = "";
    assert.equal(withBasePath("/settings"), "/settings/");
    assert.equal(withBasePath("/history"), "/history/");
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = previous;
  }
});
