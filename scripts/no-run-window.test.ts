/**
 * No purchase-run time window in the app source.
 * Allowlisted files use a day or a week for prices, company data, or a schedule.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;

/** These expressions are not a purchase-run window. */
const ALLOW_DAY_MATH = new Map<string, string>([
  ["lib/jup-prices.ts", "price cache, Token-2022 multiplier day, and PnL jump span"],
  ["lib/auto-weekly-buy.ts", "weekly purchase cadence"],
  ["lib/company-data.ts", "company-data freshness and IPO horizon"],
  ["lib/pending-tx.ts", "unconfirmed wallet transaction retention"],
  ["lib/keeper-client.ts", "weekly schedule fallback when status omits an interval"],
  ["lib/price-ref.ts", "price-reference staleness, not a purchase-run window"],
]);

const ALWAYS_REST = /RUN_WINDOW|formatRunWindow|AUTO_RUN_BLOCK|openAge|\{window\}|86_400/;
const FULL_INTERVAL_LITERAL = /\b86400\b/;
const DAY_MATH = /24\s*\*\s*60\s*\*\s*60/;

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) out.push(...filesUnder(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

test("lib and components have no purchase-run window", () => {
  const hits: string[] = [];
  for (const abs of [...filesUnder(join(ROOT, "lib")), ...filesUnder(join(ROOT, "components"))]) {
    const rel = abs.slice(ROOT.length).replace(/^\//, "");
    const text = readFileSync(abs, "utf8");
    if (ALWAYS_REST.test(text)) hits.push(`${rel}: forbidden run-window token`);
    if (FULL_INTERVAL_LITERAL.test(text) && rel !== "lib/beta-limits.ts") {
      hits.push(`${rel}: forbidden run-window token`);
    }
    if (DAY_MATH.test(text) && !ALLOW_DAY_MATH.has(rel)) hits.push(`${rel}: day math outside the allowlist`);
  }
  assert.deepEqual(hits, []);
  for (const [rel, why] of ALLOW_DAY_MATH) {
    assert.equal(why.length > 0, true, rel);
    assert.equal(
      readFileSync(join(ROOT, rel), "utf8").toLowerCase().includes("not a purchase-run window"),
      true,
      rel,
    );
  }
});
