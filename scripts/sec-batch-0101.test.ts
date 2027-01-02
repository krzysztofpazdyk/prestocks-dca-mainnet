/**
 * PREDCA-001 and PREDCA-008.
 * Synthetic keeper material only. Assertions must not print a real key.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APP_VERSION } from "../lib/app-version";
import { rpcUrl, PUBLIC_DEVNET_RPC } from "../lib/predca";
import { LOCAL_RPC, resolveSolanaRpcUrl } from "../lib/solana-rpc.mjs";
import {
  checkExportSecrets,
  configJsonProblems,
  keeperSecretSkipWarning,
} from "./check-mainnet-bundle.mjs";
import {
  nextBuildEnv,
  publishesNextVersion,
  runStaticExport,
  shouldRunMainnetBundleCheck,
  stripNextVersionInTree,
  stripNextVersionSource,
} from "./static-export.mjs";

const KEEPER_KEY = "syntheticKeeperKey0123456789abcd";
const KEEPER_URL = `https://keeper.helius-rpc.com/?api-key=${KEEPER_KEY}`;
const FRONTEND_URL = "https://frontend.helius-rpc.com/?api-key=syntheticFrontendKey9876543210";

function readRepo(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

function hasHeliusCredential(text: string): boolean {
  return /api-key=[A-Za-z0-9_-]{8,}/i.test(text) || /helius-rpc\.com\/?\?/i.test(text);
}

test("tracked env files and public config contain no Helius credentials", () => {
  for (const rel of ["../.env.example", "../.env.production", "../public/config.json"]) {
    const text = readRepo(rel);
    assert.equal(hasHeliusCredential(text), false, rel);
  }
  const config = JSON.parse(readRepo("../public/config.json")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(config).sort(), ["dcaApiUrl", "keeperUrl", "updatedAt"]);
});

test("README and .env.example document the dedicated frontend Helius key", () => {
  for (const rel of ["../README.md", "../.env.example"]) {
    const text = readRepo(rel);
    assert.match(text, /NEXT_PUBLIC_RPC_URL/);
    assert.match(text, /NEXT_PUBLIC_SOLANA_RPC/);
    assert.match(text, /predca\.app/);
    assert.match(text, /HELIUS_RPC_URL/);
    assert.match(text, /build time/i);
    assert.match(text, /never commit/i);
    assert.equal(hasHeliusCredential(text), false, rel);
  }
  assert.match(readRepo("../README.md"), /cannot be read from this repository/);
  assert.doesNotMatch(readRepo("../README.md"), /PREDCA-001|finding is closed/i);
  assert.match(readRepo("../.env.example"), /Allowed Domains/i);
});

test("frontend RPC resolution never reads HELIUS_RPC_URL", () => {
  const sources = [
    "../lib/solana-rpc.mjs",
    "../lib/predca.ts",
    "../lib/cluster.ts",
    "../lib/privy-chain.ts",
    "../lib/dca-api.ts",
    "../components/SolanaWalletProvider.tsx",
  ];
  for (const rel of sources) {
    const src = readRepo(rel);
    assert.doesNotMatch(src, /process\.env\.HELIUS_RPC_URL/, rel);
    assert.doesNotMatch(src, /env\.HELIUS_RPC_URL/, rel);
    assert.doesNotMatch(src, /\[\s*["']HELIUS_RPC_URL["']\s*\]/, rel);
  }

  assert.equal(rpcUrl({ NODE_ENV: "production", HELIUS_RPC_URL: KEEPER_URL }), PUBLIC_DEVNET_RPC);
  assert.equal(rpcUrl({ NODE_ENV: "development", HELIUS_RPC_URL: KEEPER_URL }), "http://127.0.0.1:8899");
  assert.equal(
    rpcUrl({
      NEXT_PUBLIC_RPC_URL: "https://frontend.example",
      NEXT_PUBLIC_SOLANA_RPC: "https://other.example",
      HELIUS_RPC_URL: KEEPER_URL,
    }),
    "https://frontend.example",
  );
  assert.equal(
    rpcUrl({ NEXT_PUBLIC_SOLANA_RPC: "https://other.example", HELIUS_RPC_URL: KEEPER_URL }),
    "https://other.example",
  );

  const previous = {
    HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
    NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
    NEXT_PUBLIC_SOLANA_RPC: process.env.NEXT_PUBLIC_SOLANA_RPC,
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.HELIUS_RPC_URL = KEEPER_URL;
  delete process.env.NEXT_PUBLIC_RPC_URL;
  delete process.env.NEXT_PUBLIC_SOLANA_RPC;
  try {
    setEnv("NODE_ENV", "production");
    assert.equal(resolveSolanaRpcUrl(), PUBLIC_DEVNET_RPC);
    assert.equal(resolveSolanaRpcUrl({ allowLocalFallback: true }), PUBLIC_DEVNET_RPC);
    setEnv("NODE_ENV", "development");
    assert.equal(resolveSolanaRpcUrl({ allowLocalFallback: true }), LOCAL_RPC);
    assert.equal(resolveSolanaRpcUrl({ allowLocalFallback: false }), PUBLIC_DEVNET_RPC);
    process.env.NEXT_PUBLIC_SOLANA_RPC = "https://devnet.example";
    assert.equal(resolveSolanaRpcUrl(), "https://devnet.example");
    process.env.NEXT_PUBLIC_RPC_URL = "https://frontend.example";
    assert.equal(resolveSolanaRpcUrl(), "https://frontend.example");
    assert.notEqual(resolveSolanaRpcUrl(), KEEPER_URL);
  } finally {
    restore("HELIUS_RPC_URL", previous.HELIUS_RPC_URL);
    restore("NEXT_PUBLIC_RPC_URL", previous.NEXT_PUBLIC_RPC_URL);
    restore("NEXT_PUBLIC_SOLANA_RPC", previous.NEXT_PUBLIC_SOLANA_RPC);
    restore("NODE_ENV", previous.NODE_ENV);
  }
});

function envBag(): Record<string, string | undefined> {
  return process.env;
}

function setEnv(name: string, value: string | undefined) {
  if (value === undefined) delete envBag()[name];
  else envBag()[name] = value;
}

function restore(name: string, value: string | undefined) {
  setEnv(name, value);
}

test("export check detects a synthetic keeper key without printing it", () => {
  const dir = mkdtempSync(join(tmpdir(), "predca-export-"));
  try {
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "leak.js"), `const endpoint=${JSON.stringify(KEEPER_URL)};\n`);
    writeFileSync(join(dir, "key-only.html"), `<p>${KEEPER_KEY}</p>\n`);
    writeFileSync(join(dir, "nested", "notes.json"), `${JSON.stringify({ note: KEEPER_URL })}\n`);
    writeFileSync(join(dir, "frontend.js"), `const endpoint=${JSON.stringify(FRONTEND_URL)};\n`);
    writeFileSync(
      join(dir, "config.json"),
      `${JSON.stringify({ dcaApiUrl: "https://api.predca.app", keeperUrl: "https://api.predca.app/keeper", updatedAt: "" }, null, 2)}\n`,
    );
    writeFileSync(join(dir, "app.js.map"), `{"sourcesContent":[${JSON.stringify(KEEPER_URL)}]}\n`);

    const silent = checkExportSecrets(dir, {});
    assert.deepEqual(silent, []);

    const failures = checkExportSecrets(dir, { HELIUS_RPC_URL: KEEPER_URL });
    const lines: string[] = [];
    const orig = console.error;
    console.error = (line?: unknown) => {
      lines.push(String(line));
    };
    try {
      for (const failure of failures) console.error(`FAIL ${failure}`);
    } finally {
      console.error = orig;
    }
    const blob = lines.join("\n");
    assert.equal(blob.includes(KEEPER_KEY), false);
    assert.equal(blob.includes(KEEPER_URL), false);
    assert.match(blob, /leak\.js contains HELIUS_RPC_URL$/m);
    assert.match(blob, /leak\.js contains HELIUS_RPC_URL key$/m);
    assert.match(blob, /key-only\.html contains HELIUS_RPC_URL key$/m);
    assert.match(blob, /nested\/notes\.json contains HELIUS_RPC_URL$/m);
    assert.match(blob, /app\.js\.map contains HELIUS_RPC_URL$/m);
    assert.equal(blob.includes("frontend.js"), false);

    const shortDir = mkdtempSync(join(tmpdir(), "predca-short-"));
    try {
      writeFileSync(join(shortDir, "leak.js"), "short-token-appears-here\n");
      assert.deepEqual(checkExportSecrets(shortDir, { HELIUS_RPC_URL: "short" }), []);
    } finally {
      rmSync(shortDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exported config.json rejects an RPC URL or a Helius key and allows API URLs", () => {
  const safe = JSON.stringify({
    dcaApiUrl: "https://api.predca.app",
    keeperUrl: "https://api.predca.app/keeper",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(configJsonProblems(safe), []);
  assert.deepEqual(configJsonProblems(readRepo("../public/config.json")), []);

  const rpc = JSON.stringify({
    dcaApiUrl: "https://api.devnet.solana.com",
    keeperUrl: "",
    updatedAt: "",
  });
  assert.deepEqual(configJsonProblems(rpc), ["config.json contains an RPC URL"]);

  const helius = JSON.stringify({
    dcaApiUrl: "",
    keeperUrl: "",
    updatedAt: "",
    rpcUrl: KEEPER_URL,
  });
  const problems = configJsonProblems(helius);
  assert.deepEqual(problems, [
    "config.json contains an RPC URL",
    "config.json contains a Helius key",
  ]);
  assert.equal(problems.join("\n").includes(KEEPER_KEY), false);
  assert.equal(problems.join("\n").includes(KEEPER_URL), false);

  const dir = mkdtempSync(join(tmpdir(), "predca-cfg-"));
  try {
    writeFileSync(join(dir, "only.js"), "window.next={appDir:!0}\n");
    assert.deepEqual(checkExportSecrets(dir, { HELIUS_RPC_URL: KEEPER_URL }), []);
    writeFileSync(join(dir, "config.json"), `${helius}\n`);
    const failures = checkExportSecrets(dir, {});
    assert.ok(failures.includes("config.json contains an RPC URL"));
    assert.ok(failures.includes("config.json contains a Helius key"));
    assert.equal(failures.join("\n").includes(KEEPER_KEY), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("version rewrite keeps appDir and the export check sees a leftover version", () => {
  const min = 'before;window.next={version:"16.5.2",appDir:!0};after';
  assert.equal(stripNextVersionSource(min), "before;window.next={appDir:!0};after");
  assert.equal(
    stripNextVersionSource("window.next={version:'16.5.2',appDir:!0}"),
    "window.next={appDir:!0}",
  );
  assert.equal(
    stripNextVersionSource('window.next={appDir:!0,version:"16.5.2"}'),
    "window.next={appDir:!0}",
  );
  const spaced = stripNextVersionSource('window.next = { version: "16.5.2", appDir: true }');
  assert.match(spaced, /appDir:\s*true/);
  assert.equal(publishesNextVersion(spaced), false);
  new Function(spaced);

  const pretty = stripNextVersionSource(
    'const version = "16.5.2";\nwindow.next = {\n    version,\n    appDir: true\n};\n',
  );
  assert.match(pretty, /appDir:\s*true/);
  assert.equal(publishesNextVersion(pretty), false);
  assert.match(pretty, /const version = "16\.5\.2"/);
  new Function(pretty);

  const pages = stripNextVersionSource(
    "window.next={version:r.version,get router(){return r.router},emitter:r.emitter}",
  );
  assert.match(pages, /get router\(\)\{return r\.router\}/);
  assert.match(pages, /emitter:r\.emitter/);
  assert.equal(publishesNextVersion(pages), false);

  const unrelated = 'const pkg={version:"16.5.2"};window.next={appDir:!0};APP_VERSION="6.0.6"';
  assert.equal(stripNextVersionSource(unrelated), unrelated);
  assert.equal(publishesNextVersion(unrelated), false);
  assert.equal(publishesNextVersion(min), true);

  const dir = mkdtempSync(join(tmpdir(), "predca-ver-"));
  try {
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    mkdirSync(join(dir, "_next", "static"), { recursive: true });
    const client = join(dir, "_next", "static", "chunk.js");
    writeFileSync(client, `${min}\n`);
    writeFileSync(join(dir, "node_modules", "evil.js"), `${min}\n`);
    const before = checkExportSecrets(dir, {});
    assert.deepEqual(before, [
      "_next/static/chunk.js publishes the Next.js version through window.next",
    ]);
    assert.equal(before.join("\n").includes("16.5.2"), false);
    const changed = stripNextVersionInTree(dir);
    assert.equal(changed, 1);
    assert.equal(readFileSync(client, "utf8"), "before;window.next={appDir:!0};after\n");
    assert.equal(readFileSync(join(dir, "node_modules", "evil.js"), "utf8"), `${min}\n`);
    assert.deepEqual(checkExportSecrets(dir, {}), []);
    new Function(readFileSync(client, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SKIP_UNSET =
  "SKIP HELIUS_RPC_URL: secret not set; keeper secret check skipped; other checks still run.";
const SKIP_SHORT =
  "SKIP HELIUS_RPC_URL: secret not usable; keeper secret check skipped; other checks still run.";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PROGRAM = "4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF";
const CHECK_CLI = fileURLToPath(new URL("./check-mainnet-bundle.mjs", import.meta.url));
const SHORT_SECRET = "k9x2m4q7";

function cleanBundle(): string {
  return [
    'NEXT_PUBLIC_CLUSTER:"mainnet"',
    "solana:mainnet",
    USDC,
    PROGRAM,
    "6.0.6",
    "window.next={appDir:!0}",
  ].join(";");
}

function writeCleanExport(dir: string): string {
  const root = join(dir, "out");
  mkdirSync(join(root, "_next", "static"), { recursive: true });
  writeFileSync(join(root, "_next", "static", "app.js"), `${cleanBundle()}\n`);
  writeFileSync(
    join(root, "config.json"),
    `${JSON.stringify({
      dcaApiUrl: "https://api.predca.app",
      keeperUrl: "https://api.predca.app/keeper",
      updatedAt: "",
    })}\n`,
  );
  return root;
}

function runCheckCli(
  dir: string,
  helius?: string,
  ci?: { CI?: string; CF_PAGES?: string; GITHUB_ACTIONS?: string },
) {
  // Fresh map: CI flags are opt-in and parent secrets are not inherited.
  const env: Record<string, string | undefined> = { PATH: process.env.PATH };
  if (helius !== undefined) env.HELIUS_RPC_URL = helius;
  if (ci?.CI !== undefined) env.CI = ci.CI;
  if (ci?.CF_PAGES !== undefined) env.CF_PAGES = ci.CF_PAGES;
  if (ci?.GITHUB_ACTIONS !== undefined) env.GITHUB_ACTIONS = ci.GITHUB_ACTIONS;
  return spawnSync(process.execPath, [CHECK_CLI], {
    cwd: dir,
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
}

function outputHasSecret(stdout: string | null | undefined, stderr: string | null | undefined): boolean {
  const blob = `${stdout ?? ""}\n${stderr ?? ""}`;
  return blob.includes(KEEPER_KEY) || blob.includes(KEEPER_URL) || blob.includes(SHORT_SECRET);
}

test("keeper skip warning names the variable and checkExportSecrets stays quiet", () => {
  assert.equal(keeperSecretSkipWarning(undefined), SKIP_UNSET);
  assert.equal(keeperSecretSkipWarning(""), SKIP_UNSET);
  assert.equal(keeperSecretSkipWarning(" \n\t"), SKIP_UNSET);
  assert.equal(keeperSecretSkipWarning(SHORT_SECRET), SKIP_SHORT);
  assert.equal(SKIP_SHORT.includes(SHORT_SECRET), false);
  assert.equal(keeperSecretSkipWarning(KEEPER_URL), "");
  assert.equal(keeperSecretSkipWarning(`  ${KEEPER_URL}  `), "");
  assert.equal(SKIP_UNSET.includes(KEEPER_KEY), false);
  assert.equal(SKIP_SHORT.includes(KEEPER_KEY), false);

  const dir = mkdtempSync(join(tmpdir(), "predca-quiet-"));
  try {
    writeFileSync(join(dir, "leak.js"), `${KEEPER_URL}\n`);
    assert.deepEqual(checkExportSecrets(dir, {}), []);
    assert.deepEqual(checkExportSecrets(dir, { HELIUS_RPC_URL: "" }), []);
    assert.deepEqual(checkExportSecrets(dir, { HELIUS_RPC_URL: "   " }), []);
    assert.deepEqual(checkExportSecrets(dir, { HELIUS_RPC_URL: SHORT_SECRET }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bundle checker CLI warns without a secret and still fails other export errors", () => {
  const clean = mkdtempSync(join(tmpdir(), "predca-cli-clean-"));
  const leakedJs = mkdtempSync(join(tmpdir(), "predca-cli-js-"));
  const leakedCfg = mkdtempSync(join(tmpdir(), "predca-cli-cfg-"));
  const broken = mkdtempSync(join(tmpdir(), "predca-cli-bad-"));
  try {
    writeCleanExport(clean);
    const withSecret = runCheckCli(clean, KEEPER_URL);
    assert.equal(withSecret.status, 0);
    assert.equal(outputHasSecret(withSecret.stdout, withSecret.stderr), false);
    assert.equal(`${withSecret.stdout}${withSecret.stderr}`.includes(SKIP_UNSET), false);

    const missing = runCheckCli(clean);
    assert.equal(missing.status, 0);
    assert.equal(`${missing.stdout}\n${missing.stderr}`.includes(SKIP_UNSET), true);
    assert.equal(outputHasSecret(missing.stdout, missing.stderr), false);

    const empty = runCheckCli(clean, "");
    assert.equal(empty.status, 0);
    assert.equal(`${empty.stdout}\n${empty.stderr}`.includes(SKIP_UNSET), true);
    assert.equal(outputHasSecret(empty.stdout, empty.stderr), false);

    const blank = runCheckCli(clean, " \t");
    assert.equal(blank.status, 0);
    assert.equal(`${blank.stdout}\n${blank.stderr}`.includes(SKIP_UNSET), true);

    const short = runCheckCli(clean, SHORT_SECRET);
    assert.equal(short.status, 0);
    assert.equal(`${short.stdout}\n${short.stderr}`.includes(SKIP_SHORT), true);
    assert.equal(outputHasSecret(short.stdout, short.stderr), false);

    const jsRoot = writeCleanExport(leakedJs);
    writeFileSync(join(jsRoot, "_next", "static", "leak.js"), `const endpoint=${JSON.stringify(KEEPER_URL)};\n`);
    const jsLeak = runCheckCli(leakedJs, KEEPER_URL);
    assert.notEqual(jsLeak.status, 0);
    assert.equal(outputHasSecret(jsLeak.stdout, jsLeak.stderr), false);
    assert.equal(/contains HELIUS_RPC_URL/.test(`${jsLeak.stdout}\n${jsLeak.stderr}`), true);

    const cfgRoot = writeCleanExport(leakedCfg);
    writeFileSync(
      join(cfgRoot, "config.json"),
      `${JSON.stringify({ dcaApiUrl: KEEPER_URL, keeperUrl: "https://api.predca.app/keeper", updatedAt: "" })}\n`,
    );
    const cfgLeak = runCheckCli(leakedCfg, KEEPER_URL);
    assert.notEqual(cfgLeak.status, 0);
    assert.equal(outputHasSecret(cfgLeak.stdout, cfgLeak.stderr), false);
    assert.equal(/config\.json/.test(`${cfgLeak.stdout}\n${cfgLeak.stderr}`), true);

    const badRoot = writeCleanExport(broken);
    writeFileSync(join(badRoot, "_next", "static", "app.js"), `${cleanBundle().replace("6.0.6", "0.0.0")}\n`);
    const other = runCheckCli(broken);
    assert.notEqual(other.status, 0);
    assert.equal(`${other.stdout}\n${other.stderr}`.includes(SKIP_UNSET), true);
    assert.equal(/APP_VERSION 6\.0\.6 missing/.test(`${other.stdout}\n${other.stderr}`), true);
    assert.equal(outputHasSecret(other.stdout, other.stderr), false);
  } finally {
    rmSync(clean, { recursive: true, force: true });
    rmSync(leakedJs, { recursive: true, force: true });
    rmSync(leakedCfg, { recursive: true, force: true });
    rmSync(broken, { recursive: true, force: true });
  }
});

type ExportEnv = Record<string, string | undefined>;
type ExportSpawn = (
  command: string,
  args: string[],
  options: { stdio: string; env: ExportEnv; shell: boolean },
) => { status: number | null };

function runExportProbe(
  env: ExportEnv,
  spawn: ExportSpawn,
  present: Set<string>,
  calls: string[],
) {
  return runStaticExport({
    env,
    existsSync: (path: string) => present.has(path),
    renameSync: (from: string, to: string) => {
      present.delete(from);
      present.add(to);
    },
    rmSync: (path: string) => {
      calls.push(`rm ${path}`);
      present.delete(path);
    },
    writeFileSync: (path: string) => {
      calls.push(`write ${path}`);
    },
    stripNextVersionInTree: (root: string) => {
      calls.push(`strip ${root}`);
      return 0;
    },
    applyPageCsp: () => {
      calls.push("csp");
      return 0;
    },
    spawn: (command: string, args: string[], options: { stdio: string; env: ExportEnv; shell: boolean }) => {
      const check = args[0]?.includes("check-mainnet-bundle.mjs") === true;
      calls.push(check ? "spawn check" : "spawn next");
      return spawn(command, args, options);
    },
  });
}

test("CI mainnet export runs Next, strips the version, then checks", () => {
  const calls: string[] = [];
  const present = new Set(["app/api", "out"]);
  const status = runExportProbe(
    {
      CI: "true",
      NEXT_PUBLIC_CLUSTER: " Mainnet ",
      HELIUS_RPC_URL: KEEPER_URL,
      PATH: "/bin",
    },
    (command, args, options) => {
      const check = args[0]?.includes("check-mainnet-bundle.mjs") === true;
      assert.equal(options.shell, false);
      assert.equal(options.stdio, "inherit");
      if (!check) {
        assert.equal(command, "npx");
        assert.deepEqual(args, ["next", "build", "--webpack"]);
        assert.equal(Object.prototype.hasOwnProperty.call(options.env, "HELIUS_RPC_URL"), false);
        assert.equal(options.env.PATH, "/bin");
        assert.equal(options.env.CI, "true");
        assert.equal(options.env.NEXT_PUBLIC_CLUSTER, " Mainnet ");
      } else {
        assert.equal(command, process.execPath);
        assert.equal(args.length, 1);
        assert.equal(args[0]?.endsWith("check-mainnet-bundle.mjs"), true);
        assert.equal(options.env.HELIUS_RPC_URL === KEEPER_URL, true);
      }
      return { status: 0 };
    },
    present,
    calls,
  );
  assert.equal(status, 0);
  assert.deepEqual(calls, [
    "spawn next",
    "write out/.nojekyll",
    "strip out",
    "csp",
    "spawn check",
  ]);
  assert.equal(present.has("app/api"), true);
  assert.equal(present.has("app/_api_export_stash"), false);

  const parent = {
    CI: "true",
    HELIUS_RPC_URL: KEEPER_URL,
    NEXT_PUBLIC_CLUSTER: "mainnet",
  };
  const copied = nextBuildEnv(parent);
  assert.equal(Object.prototype.hasOwnProperty.call(copied, "HELIUS_RPC_URL"), false);
  assert.equal(copied.CI, "true");
  assert.equal(copied.NEXT_PUBLIC_CLUSTER, "mainnet");
  assert.equal(parent.HELIUS_RPC_URL === KEEPER_URL, true);
});

test("a failed build skips the bundle check and a check failure fails the build", () => {
  const failedCalls: string[] = [];
  const failedPresent = new Set(["app/api", "out", ".next/types/app/api"]);
  const failed = runExportProbe(
    { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet", HELIUS_RPC_URL: KEEPER_URL },
    () => ({ status: 2 }),
    failedPresent,
    failedCalls,
  );
  assert.equal(failed, 2);
  assert.deepEqual(
    failedCalls.filter((line) => line.startsWith("spawn") || line.startsWith("strip") || line.startsWith("write")),
    ["spawn next"],
  );
  assert.equal(failedPresent.has("app/api"), true);
  assert.equal(failedPresent.has(".next/types/app/api"), false);

  const checkCalls: string[] = [];
  const checkPresent = new Set(["app/api", "out"]);
  const checkFailed = runExportProbe(
    { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet", HELIUS_RPC_URL: KEEPER_URL },
    (_command, args) => ({ status: args[0]?.includes("check-mainnet-bundle.mjs") ? 5 : 0 }),
    checkPresent,
    checkCalls,
  );
  assert.equal(checkFailed, 5);
  assert.deepEqual(checkCalls, [
    "spawn next",
    "write out/.nojekyll",
    "strip out",
    "csp",
    "spawn check",
  ]);

  const signalCalls: string[] = [];
  const signalStatus = runExportProbe(
    { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet" },
    () => ({ status: null }),
    new Set(["app/api", "out"]),
    signalCalls,
  );
  assert.equal(signalStatus, 1);
  assert.deepEqual(signalCalls, ["spawn next"]);
});

test("devnet and local builds do not run the mainnet bundle check", () => {
  for (const env of [
    { CI: "true", NEXT_PUBLIC_CLUSTER: "devnet" },
    { CI: "true", NEXT_PUBLIC_CLUSTER: " Mainnet-beta " },
    { NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "false", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "0", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "false", CF_PAGES: "0", GITHUB_ACTIONS: "false", NEXT_PUBLIC_CLUSTER: "mainnet" },
  ]) {
    assert.equal(shouldRunMainnetBundleCheck(env), false, JSON.stringify(env));
  }
  for (const env of [
    { CI: "true", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "1", NEXT_PUBLIC_CLUSTER: " Mainnet " },
    { CI: "false", CF_PAGES: "1", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { GITHUB_ACTIONS: "true", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "0", GITHUB_ACTIONS: "true", NEXT_PUBLIC_CLUSTER: "MAINNET" },
  ]) {
    assert.equal(shouldRunMainnetBundleCheck(env), true, JSON.stringify(env));
  }

  for (const env of [
    { CI: "true", NEXT_PUBLIC_CLUSTER: "devnet", HELIUS_RPC_URL: KEEPER_URL },
    { NEXT_PUBLIC_CLUSTER: "mainnet", HELIUS_RPC_URL: KEEPER_URL },
    { CI: "false", NEXT_PUBLIC_CLUSTER: "mainnet" },
    { CI: "0", NEXT_PUBLIC_CLUSTER: "mainnet" },
  ]) {
    const calls: string[] = [];
    const status = runExportProbe(env, () => ({ status: 0 }), new Set(["app/api", "out"]), calls);
    assert.equal(status, 0);
    assert.deepEqual(calls, ["spawn next", "write out/.nojekyll", "strip out", "csp"]);
  }
});

test("Next.js dependency and APP_VERSION stay put, and the header flag is off", () => {
  const pkg = JSON.parse(readRepo("../package.json")) as { dependencies: { next: string } };
  assert.equal(pkg.dependencies.next, "16.5.2");
  assert.equal(APP_VERSION, "6.0.6");
  assert.match(readRepo("../next.config.ts"), /poweredByHeader:\s*false/);
  const checker = readRepo("./check-mainnet-bundle.mjs");
  assert.match(checker, /APP_VERSION 6\.0\.6 missing from the client bundle/);
  assert.match(checker, /NEXT_PUBLIC_CLUSTER is not inlined to mainnet/);
  assert.match(checker, /usdc mint missing from the client bundle/);
  assert.match(checker, /mainnet program id missing from the client bundle/);
});

const FAIL_UNSET =
  "FAIL HELIUS_RPC_URL: secret not set; keeper secret check required in CI.";
const FAIL_SHORT =
  "FAIL HELIUS_RPC_URL: secret not usable; keeper secret check required in CI.";
const ENC_URL = `https://keeper.helius-rpc.com/AA?api-key=${KEEPER_KEY}`;
const HYPHEN_KEY = "synthetic-KeeperKey0123456789ab";
const HYPHEN_URL = `https://keeper.helius-rpc.com/AA?api-key=${HYPHEN_KEY}`;
const ELEVEN = "shortsecret";
const TWELVE = "xxxxxxxxxxxx";

function cliBlob(result: { stdout?: string | null; stderr?: string | null }): string {
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
}

function assertNoMaterial(blob: string, materials: readonly string[]) {
  for (const material of materials) {
    if (material.length < 8) continue;
    assert.equal(blob.includes(material), false, "checker output leaked secret material");
  }
}

function percentAll(value: string, upper: boolean): string {
  return Buffer.from(value, "utf8")
    .toString("hex")
    .replace(/../g, (pair) => `%${upper ? pair.toUpperCase() : pair}`);
}

function unicodeAll(value: string, upper: boolean): string {
  let out = "";
  for (const ch of value) {
    const hex = ch.charCodeAt(0).toString(16).padStart(4, "0");
    out += `\\u${upper ? hex.toUpperCase() : hex}`;
  }
  return out;
}

function b64Forms(value: string): { padded: string; bare: string; url: string; urlPad: string } {
  const padded = Buffer.from(value, "utf8").toString("base64");
  const bare = padded.replace(/=+$/g, "");
  const url = Buffer.from(value, "utf8").toString("base64url");
  const urlPad = url + "=".repeat((4 - (url.length % 4)) % 4);
  return { padded, bare, url, urlPad };
}

function hexForms(value: string): { lower: string; upper: string; mixed: string } {
  const lower = Buffer.from(value, "utf8").toString("hex");
  const upper = lower.toUpperCase();
  let flipped = false;
  const mixed = [...lower]
    .map((ch) => {
      if (!flipped && ch >= "a" && ch <= "f") {
        flipped = true;
        return ch.toUpperCase();
      }
      return ch;
    })
    .join("");
  return { lower, upper, mixed };
}

function partialUnicodeAt(value: string, index: number, upper: boolean): string {
  const hex = value.charCodeAt(index).toString(16).padStart(4, "0");
  const token = `\\u${upper ? hex.toUpperCase() : hex}`;
  return value.slice(0, index) + token + value.slice(index + 1);
}

function partialPercentAt(value: string, index: number, upper: boolean): string {
  const hex = value.charCodeAt(index).toString(16).padStart(2, "0");
  const token = `%${upper ? hex.toUpperCase() : hex}`;
  return value.slice(0, index) + token + value.slice(index + 1);
}

function secretForms(value: string): string[] {
  const b64 = b64Forms(value);
  const hex = hexForms(value);
  return [
    value,
    b64.padded,
    b64.bare,
    b64.url,
    b64.urlPad,
    hex.lower,
    hex.upper,
    hex.mixed,
    percentAll(value, false),
    percentAll(value, true),
    unicodeAll(value, false),
    unicodeAll(value, true),
  ];
}

function expectFileLines(failures: string[], file: string, kinds: Array<"url" | "key">) {
  const got = failures.filter((line) => line.startsWith(`${file} `)).sort();
  const want = kinds
    .map((kind) =>
      kind === "url" ? `${file} contains HELIUS_RPC_URL` : `${file} contains HELIUS_RPC_URL key`,
    )
    .sort();
  assert.deepEqual(got, want, file);
}

test("CI requires a usable keeper secret and local runs still warn", () => {
  assert.equal(ELEVEN.length < 12, true);
  assert.equal(TWELVE.length, 12);
  const dir = mkdtempSync(join(tmpdir(), "predca-ci-secret-"));
  const quiet = secretForms(KEEPER_URL).concat(secretForms(KEEPER_KEY), [SHORT_SECRET, ELEVEN, TWELVE]);
  try {
    writeCleanExport(dir);
    const cases: Array<{
      helius?: string;
      ci?: { CI?: string; CF_PAGES?: string; GITHUB_ACTIONS?: string };
      status: number;
      includes: string;
      excludes: string[];
    }> = [
      { ci: { CI: "true" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle", SKIP_UNSET] },
      { helius: "", ci: { CI: "true" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle"] },
      { helius: " \n\t ", ci: { CI: "true" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle"] },
      {
        helius: ELEVEN,
        ci: { CI: "true" },
        status: 1,
        includes: FAIL_SHORT,
        excludes: ["ok mainnet client bundle", SKIP_SHORT, ELEVEN],
      },
      {
        helius: SHORT_SECRET,
        ci: { CI: "true" },
        status: 1,
        includes: FAIL_SHORT,
        excludes: ["ok mainnet client bundle", SHORT_SECRET],
      },
      { status: 0, includes: SKIP_UNSET, excludes: [FAIL_UNSET] },
      { ci: { CI: "false" }, status: 0, includes: SKIP_UNSET, excludes: [FAIL_UNSET] },
      { ci: { CI: "0" }, status: 0, includes: SKIP_UNSET, excludes: [FAIL_UNSET] },
      { helius: "", ci: { CI: "false" }, status: 0, includes: SKIP_UNSET, excludes: [FAIL_UNSET] },
      { helius: " \t", ci: { CI: "0" }, status: 0, includes: SKIP_UNSET, excludes: [FAIL_UNSET] },
      {
        helius: SHORT_SECRET,
        ci: { CI: "false" },
        status: 0,
        includes: SKIP_SHORT,
        excludes: [FAIL_SHORT, SHORT_SECRET],
      },
      {
        helius: KEEPER_URL,
        ci: { CI: "true" },
        status: 0,
        includes: "ok mainnet client bundle",
        excludes: [FAIL_UNSET, FAIL_SHORT, SKIP_UNSET, SKIP_SHORT],
      },
      { ci: { CF_PAGES: "1" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle"] },
      { ci: { GITHUB_ACTIONS: "true" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle"] },
      {
        ci: { CI: "false", CF_PAGES: "1" },
        status: 1,
        includes: FAIL_UNSET,
        excludes: ["ok mainnet client bundle"],
      },
      {
        helius: SHORT_SECRET,
        ci: { GITHUB_ACTIONS: "true" },
        status: 1,
        includes: FAIL_SHORT,
        excludes: [SHORT_SECRET, "ok mainnet client bundle"],
      },
      { ci: { CI: "1" }, status: 1, includes: FAIL_UNSET, excludes: ["ok mainnet client bundle"] },
      {
        helius: TWELVE,
        ci: { CI: "true" },
        status: 0,
        includes: "ok mainnet client bundle",
        excludes: [FAIL_UNSET, FAIL_SHORT, SKIP_UNSET, TWELVE],
      },
    ];
    cases.forEach((item, index) => {
      const result = runCheckCli(dir, item.helius, item.ci);
      const blob = cliBlob(result);
      assert.equal(result.status, item.status, `ci case ${index}`);
      assert.equal(blob.includes(item.includes), true, `ci case ${index} missing marker`);
      for (const banned of item.excludes) {
        assert.equal(blob.includes(banned), false, `ci case ${index} extra marker`);
      }
      assertNoMaterial(blob, quiet);
    });

    const previous = {
      CI: process.env.CI,
      CF_PAGES: process.env.CF_PAGES,
      GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
      HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
    };
    process.env.CI = "true";
    process.env.CF_PAGES = "1";
    process.env.GITHUB_ACTIONS = "true";
    process.env.HELIUS_RPC_URL = KEEPER_URL;
    try {
      const isolated = runCheckCli(dir);
      const blob = cliBlob(isolated);
      assert.equal(isolated.status, 0);
      assert.equal(blob.includes(SKIP_UNSET), true);
      assert.equal(blob.includes(FAIL_UNSET), false);
      assertNoMaterial(blob, quiet);
    } finally {
      restore("CI", previous.CI);
      restore("CF_PAGES", previous.CF_PAGES);
      restore("GITHUB_ACTIONS", previous.GITHUB_ACTIONS);
      restore("HELIUS_RPC_URL", previous.HELIUS_RPC_URL);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("encoded keeper leaks in text, css, and svg fail without printing the secret", () => {
  const keyB64 = b64Forms(KEEPER_KEY);
  const urlB64 = b64Forms(ENC_URL);
  const keyHex = hexForms(KEEPER_KEY);
  const urlHex = hexForms(ENC_URL);
  assert.equal(keyB64.bare === keyB64.padded, false, "key base64 padding collapsed");
  assert.equal(urlB64.bare === urlB64.url, false, "url base64url collapsed");
  assert.equal(urlB64.padded.includes("/"), true, "standard base64 case missing");
  assert.equal(urlB64.url.includes("_"), true, "base64url case missing");
  assert.equal(urlB64.padded.includes(KEEPER_KEY), false, "url base64 contained the raw key");
  assert.equal(urlB64.url.includes(keyB64.bare), false, "url base64 contained the key encoding");
  assert.equal(urlHex.lower.endsWith(keyHex.lower), true, "hex suffix assumption");
  assert.equal(keyHex.mixed === keyHex.lower, false, "mixed hex collapsed");

  const apiHyphen = ENC_URL.indexOf("api-key") + 3;
  const keyK = KEEPER_KEY.indexOf("K");
  const hyphenAt = HYPHEN_KEY.indexOf("-");
  const materials: string[] = [];
  const remember = (value: string) => {
    materials.push(value);
    return value;
  };

  const dir = mkdtempSync(join(tmpdir(), "predca-encoded-leak-"));
  try {
    const root = writeCleanExport(dir);
    const keyOnly: Array<[string, string]> = [
      ["plain-key.txt", KEEPER_KEY],
      ["b64-key.txt", keyB64.padded],
      ["b64-key-bare.txt", keyB64.bare],
      ["b64url-key.txt", keyB64.url],
      ["b64url-key-pad.txt", keyB64.urlPad],
      ["hex-key-lower.txt", keyHex.lower],
      ["hex-key-upper.txt", keyHex.upper],
      ["hex-key-mixed.txt", keyHex.mixed],
      ["u-key-lower.txt", unicodeAll(KEEPER_KEY, false)],
      ["u-key-upper.txt", unicodeAll(KEEPER_KEY, true)],
      ["u-key-partial.txt", partialUnicodeAt(KEEPER_KEY, keyK, true)],
      ["u-key-partial-lower.txt", partialUnicodeAt(KEEPER_KEY, keyK, false)],
      ["pct-key.txt", percentAll(KEEPER_KEY, false)],
      ["pct-key-upper.txt", percentAll(KEEPER_KEY, true)],
      ["pct-key-partial.txt", partialPercentAt(KEEPER_KEY, keyK, true)],
      ["pct-key-partial-lower.txt", partialPercentAt(KEEPER_KEY, keyK, false)],
    ];
    const urlBoth: Array<[string, string]> = [
      ["plain-url.txt", ENC_URL],
      ["hex-url-lower.txt", urlHex.lower],
      ["hex-url-upper.txt", urlHex.upper],
      ["hex-url-mixed.txt", urlHex.mixed],
      ["u-url.txt", unicodeAll(ENC_URL, false)],
      ["u-url-upper.txt", unicodeAll(ENC_URL, true)],
      ["u-url-partial.txt", partialUnicodeAt(ENC_URL, apiHyphen, true)],
      ["u-url-partial-lower.txt", partialUnicodeAt(ENC_URL, apiHyphen, false)],
      ["pct-url.txt", percentAll(ENC_URL, false)],
      ["pct-url-upper.txt", percentAll(ENC_URL, true)],
      ["pct-url-2D.txt", partialPercentAt(ENC_URL, apiHyphen, true)],
      ["pct-url-2d.txt", partialPercentAt(ENC_URL, apiHyphen, false)],
    ];
    const urlOnly: Array<[string, string]> = [
      ["b64-url.txt", urlB64.padded],
      ["b64-url-bare.txt", urlB64.bare],
      ["b64url-url.txt", urlB64.url],
      ["b64url-url-pad.txt", urlB64.urlPad],
    ];
    let mixed = ENC_URL.replace("-", "%2D");
    mixed = mixed.replace("-", "\\u002d");
    const writes: Array<[string, string, Array<"url" | "key">]> = [
      ...keyOnly.map(([name, body]): [string, string, Array<"url" | "key">] => [name, body, ["key"]]),
      ...urlBoth.map(([name, body]): [string, string, Array<"url" | "key">] => [name, body, ["url", "key"]]),
      ...urlOnly.map(([name, body]): [string, string, Array<"url" | "key">] => [name, body, ["url"]]),
      ["mixed-escapes.txt", mixed, ["url", "key"]],
      ["dup-key.txt", `${KEEPER_KEY}\n${keyB64.padded}\n`, ["key"]],
      ["leak.css", `.x{content:"${KEEPER_KEY}"}`, ["key"]],
      ["LEAK.CSS", `/* ${ENC_URL} */`, ["url", "key"]],
      ["leak.svg", `<svg>${ENC_URL}</svg>`, ["url", "key"]],
      ["icon.SVG", `<svg>${KEEPER_KEY}</svg>`, ["key"]],
    ];
    for (const [name, body] of writes) {
      remember(body);
      writeFileSync(join(root, name), `${body}\n`);
    }
    const failures = checkExportSecrets(root, { HELIUS_RPC_URL: ENC_URL });
    for (const [name, , kinds] of writes) expectFileLines(failures, name, kinds);
    assert.equal(failures.some((line) => line.startsWith("config.json ")), false);

    const cli = runCheckCli(dir, ENC_URL, { CI: "true" });
    const blob = cliBlob(cli);
    assert.equal(cli.status, 1);
    assert.equal(blob.includes("leak.css contains HELIUS_RPC_URL key"), true);
    assert.equal(blob.includes("icon.SVG contains HELIUS_RPC_URL key"), true);
    assert.equal(blob.includes("leak.svg contains HELIUS_RPC_URL"), true);
    assert.equal(blob.includes("LEAK.CSS contains HELIUS_RPC_URL"), true);
    assert.equal(blob.includes("ok mainnet client bundle"), false);
    assert.equal(blob.includes(FAIL_UNSET), false);
    assertNoMaterial(blob, materials.concat(secretForms(KEEPER_KEY), secretForms(ENC_URL)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const hyphenDir = mkdtempSync(join(tmpdir(), "predca-hyphen-key-"));
  try {
    const root = writeCleanExport(hyphenDir);
    const bodies = [
      ["hyphen-pct.txt", partialPercentAt(HYPHEN_KEY, hyphenAt, true)],
      ["hyphen-pct-lower.txt", partialPercentAt(HYPHEN_KEY, hyphenAt, false)],
      ["hyphen-u.txt", partialUnicodeAt(HYPHEN_KEY, hyphenAt, true)],
      ["hyphen-u-lower.txt", partialUnicodeAt(HYPHEN_KEY, hyphenAt, false)],
    ] as const;
    for (const [name, body] of bodies) writeFileSync(join(root, name), `${body}\n`);
    const failures = checkExportSecrets(root, { HELIUS_RPC_URL: HYPHEN_URL });
    for (const [name] of bodies) expectFileLines(failures, name, ["key"]);
    const cli = runCheckCli(hyphenDir, HYPHEN_URL);
    assert.equal(cli.status, 1);
    assertNoMaterial(
      cliBlob(cli),
      bodies
        .map(([, body]) => body)
        .concat(secretForms(HYPHEN_KEY), secretForms(HYPHEN_URL)),
    );
  } finally {
    rmSync(hyphenDir, { recursive: true, force: true });
  }
});

test("clean css and svg, broken percent, and the frontend key stay quiet", () => {
  const dir = mkdtempSync(join(tmpdir(), "predca-encoded-clean-"));
  const materials = secretForms(KEEPER_KEY).concat(secretForms(ENC_URL), secretForms(FRONTEND_URL));
  try {
    const root = writeCleanExport(dir);
    const frontendKey = "syntheticFrontendKey9876543210";
    const keyB64 = b64Forms(frontendKey);
    const urlB64 = b64Forms(FRONTEND_URL);
    const keyHex = hexForms(frontendKey);
    const urlHex = hexForms(FRONTEND_URL);
    const apiHyphen = FRONTEND_URL.indexOf("api-key") + 3;
    const files: Array<[string, string]> = [
      ["clean.css", ".card{color:#112233}\n"],
      ["clean.CSS", ".card{color:#abcdef}\n"],
      ["clean.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>ok</text></svg>\n"],
      ["clean.SVG", "<svg><rect width=\"1\" height=\"1\"/></svg>\n"],
      [
        "bad-percent.txt",
        `% ${"%".repeat(4000)} %2 %ZZ %2G %%2d \\u \\u12 \\uXXXX \\uGHIJ \\u00GG 100%\n`,
      ],
      ["front-key.txt", `${frontendKey}\n`],
      ["front-b64.txt", `${keyB64.padded}\n`],
      ["front-b64-bare.txt", `${keyB64.bare}\n`],
      ["front-b64url.txt", `${keyB64.url}\n`],
      ["front-b64url-pad.txt", `${keyB64.urlPad}\n`],
      ["front-hex.txt", `${keyHex.lower}\n`],
      ["front-hex-upper.txt", `${keyHex.upper}\n`],
      ["front-hex-mixed.txt", `${keyHex.mixed}\n`],
      ["front-u.txt", `${unicodeAll(frontendKey, false)}\n`],
      ["front-u-upper.txt", `${unicodeAll(frontendKey, true)}\n`],
      ["front-u-partial.txt", `${partialUnicodeAt(frontendKey, frontendKey.indexOf("F"), true)}\n`],
      ["front-pct.txt", `${percentAll(frontendKey, false)}\n`],
      ["front-pct-upper.txt", `${percentAll(frontendKey, true)}\n`],
      ["front-pct-partial.txt", `${partialPercentAt(frontendKey, frontendKey.indexOf("F"), false)}\n`],
      ["front-url.txt", `${FRONTEND_URL}\n`],
      ["front-url-b64.txt", `${urlB64.padded}\n`],
      ["front-url-b64-bare.txt", `${urlB64.bare}\n`],
      ["front-url-b64url.txt", `${urlB64.url}\n`],
      ["front-url-b64url-pad.txt", `${urlB64.urlPad}\n`],
      ["front-url-hex.txt", `${urlHex.lower}\n`],
      ["front-url-hex-upper.txt", `${urlHex.upper}\n`],
      ["front-url-hex-mixed.txt", `${urlHex.mixed}\n`],
      ["front-url-u.txt", `${unicodeAll(FRONTEND_URL, false)}\n`],
      ["front-url-u-partial.txt", `${partialUnicodeAt(FRONTEND_URL, apiHyphen, false)}\n`],
      ["front-url-pct.txt", `${percentAll(FRONTEND_URL, true)}\n`],
      ["front-url-pct-2d.txt", `${partialPercentAt(FRONTEND_URL, apiHyphen, false)}\n`],
      ["front-url-pct-2D.txt", `${partialPercentAt(FRONTEND_URL, apiHyphen, true)}\n`],
    ];
    for (const [name, body] of files) {
      materials.push(body);
      writeFileSync(join(root, name), body);
    }
    assert.deepEqual(checkExportSecrets(root, { HELIUS_RPC_URL: ENC_URL }), []);
    const cli = runCheckCli(dir, ENC_URL, { CI: "true" });
    const blob = cliBlob(cli);
    assert.equal(cli.status, 0);
    assert.equal(blob.includes("ok mainnet client bundle"), true);
    assert.equal(blob.includes("FAIL "), false);
    assertNoMaterial(blob, materials);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
