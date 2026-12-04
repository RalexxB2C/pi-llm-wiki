#!/usr/bin/env node
// Claude Code runtime bootstrap for the llm-wiki plugin.
//
// Claude Code installs plugins by copying the repository without running any
// install or build step, so the plugin root has neither node_modules nor the
// compiled MCP server. This script installs the runtime dependencies (with
// lifecycle scripts, so qmd's native better-sqlite3 builds) and compiles the
// MCP server into the plugin's persistent data directory, keyed by a stamp so
// it reruns only when the dependency set or the sources change.
//
// Used three ways:
//   node claude-bootstrap.mjs --background  SessionStart: start a detached install if needed
//   node claude-bootstrap.mjs               run the install in the foreground
//   import { ensureRuntime, runtimeStatus }  MCP launcher and recall hook
//
// Never writes to stdout: SessionStart stdout becomes model context and the
// MCP launcher's stdout is the JSON-RPC channel. Progress goes to
// <data>/bootstrap.log.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOCK_STALE_MS = 20 * 60 * 1000;
const POLL_MS = 500;

/** Packages the compiled MCP server imports at runtime beyond `dependencies`. */
const RUNTIME_EXTRAS = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "typebox"];
/** Packages needed only to compile the server. */
const BUILD_EXTRAS = ["typescript", "@types/node"];

export function pluginRoot() {
  const fromEnv = usableEnv(process.env.CLAUDE_PLUGIN_ROOT);
  return fromEnv ? resolve(fromEnv) : resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

/**
 * Persistent data directory. Claude Code exports CLAUDE_PLUGIN_DATA to hooks;
 * the MCP launcher receives it as LLM_WIKI_PLUGIN_DATA from the manifest's
 * mcpServers entry. An unexpanded `${...}` placeholder counts as unset.
 */
export function dataDir() {
  const fromEnv =
    usableEnv(process.env.CLAUDE_PLUGIN_DATA) ?? usableEnv(process.env.LLM_WIKI_PLUGIN_DATA);
  return resolve(fromEnv ?? join(homedir(), ".claude", "plugins", "data", "llm-wiki-ralexx"));
}

function usableEnv(value) {
  const trimmed = value?.trim();
  return trimmed && !trimmed.includes("${") ? trimmed : undefined;
}

/** The package.json written into the data directory. */
export function runtimeManifest(root = pluginRoot()) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const pick = (name) =>
    pkg.dependencies?.[name] ??
    pkg.optionalDependencies?.[name] ??
    pkg.devDependencies?.[name] ??
    pkg.peerDependencies?.[name] ??
    "*";
  const dependencies = { ...pkg.dependencies };
  for (const name of [...RUNTIME_EXTRAS, ...BUILD_EXTRAS]) dependencies[name] = pick(name);
  return {
    name: "llm-wiki-claude-runtime",
    private: true,
    type: "module",
    dependencies,
    optionalDependencies: { ...pkg.optionalDependencies },
  };
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function sourceFingerprint(root) {
  const entries = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) {
        const stat = statSync(path);
        entries.push(`${path}:${stat.size}:${stat.mtimeMs}`);
      }
    }
  };
  walk(join(root, "extensions", "llm-wiki", "lib"));
  walk(join(root, "mcp"));
  for (const name of ["tsconfig.json", "tsconfig.mcp.json"]) {
    const path = join(root, name);
    if (existsSync(path)) entries.push(`${path}:${readFileSync(path, "utf8")}`);
  }
  return entries.sort().join("\n");
}

function stamps(root, data) {
  const manifest = JSON.stringify(runtimeManifest(root));
  const deps = hash(manifest);
  const build = hash(`${deps}\n${realpathSync(root)}\n${sourceFingerprint(root)}`);
  return { manifest, deps, build, data };
}

function readStamp(data, name) {
  try {
    return readFileSync(join(data, name), "utf8").trim();
  } catch {
    return "";
  }
}

/** Whether the compiled server in the data directory matches the current plugin. */
export function runtimeStatus(root = pluginRoot(), data = dataDir()) {
  const entry = join(data, "dist", "mcp", "index.js");
  const current = stamps(root, data);
  return {
    data,
    entry,
    distDir: join(data, "dist"),
    ready: existsSync(entry) && readStamp(data, ".build-stamp") === current.build,
    compiled: existsSync(entry),
  };
}

function log(data, message) {
  try {
    mkdirSync(data, { recursive: true });
    appendFileSync(join(data, "bootstrap.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Logging must never break the bootstrap.
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function tryLock(lockDir) {
  try {
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, "pid"), String(process.pid));
    return true;
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
  }
  // Break a lock left behind by a crashed or long-dead installer.
  try {
    const pid = Number(readFileSync(join(lockDir, "pid"), "utf8"));
    const age = Date.now() - statSync(lockDir).mtimeMs;
    if ((Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) || age > LOCK_STALE_MS) {
      rmSync(lockDir, { recursive: true, force: true });
      return tryLock(lockDir);
    }
  } catch {
    // The holder may have just released it; the caller polls again.
  }
  return false;
}

function run(data, command, args, options = {}) {
  log(data, `$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: data,
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.stdout) log(data, result.stdout.trimEnd());
  if (result.stderr) log(data, result.stderr.trimEnd());
  if (result.error) log(data, `spawn error: ${result.error.message}`);
  return result;
}

function install(root, data, current) {
  writeFileSync(join(data, "package.json"), `${JSON.stringify(runtimeManifest(root), null, 2)}\n`);
  if (readStamp(data, ".deps-stamp") === current.deps && existsSync(join(data, "node_modules"))) {
    return;
  }
  // --legacy-peer-deps: npm otherwise silently drops @tobilu/qmd because of its
  // typescript@^5.9 peer (issue #302); pi passes the same flag.
  const result = run(data, "npm", [
    "install",
    "--no-audit",
    "--no-fund",
    "--legacy-peer-deps",
    "--loglevel=error",
  ]);
  if (result.status !== 0) throw new Error(`npm install failed (exit ${result.status})`);
  writeFileSync(join(data, ".deps-stamp"), `${current.deps}\n`);
}

function compile(root, data) {
  const next = join(data, "dist.next");
  rmSync(next, { recursive: true, force: true });
  const tsconfig = join(data, "tsconfig.build.json");
  writeFileSync(
    tsconfig,
    `${JSON.stringify(
      {
        extends: join(root, "tsconfig.mcp.json"),
        compilerOptions: {
          noEmit: false,
          noCheck: true,
          rootDir: root,
          outDir: next,
          typeRoots: [join(data, "node_modules", "@types")],
        },
        include: [
          join(root, "extensions", "llm-wiki", "lib", "**", "*.ts"),
          join(root, "mcp", "**", "*.ts"),
        ],
      },
      null,
      2,
    )}\n`,
  );
  const tsc = join(data, "node_modules", "typescript", "bin", "tsc");
  // Type errors are irrelevant here (noCheck); success means the entry was emitted.
  run(data, process.execPath, [tsc, "-p", tsconfig]);
  if (!existsSync(join(next, "mcp", "index.js"))) {
    throw new Error("TypeScript did not emit mcp/index.js");
  }
  writeFileSync(join(next, "package.json"), '{"type":"module"}\n');
  const dist = join(data, "dist");
  const old = join(data, "dist.old");
  rmSync(old, { recursive: true, force: true });
  if (existsSync(dist)) renameSync(dist, old);
  renameSync(next, dist);
  rmSync(old, { recursive: true, force: true });
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * Make the compiled runtime current, waiting for a concurrent installer if one
 * holds the lock. Resolves with the runtime status; throws on install failure
 * or when `timeoutMs` elapses first.
 */
export async function ensureRuntime({
  root = pluginRoot(),
  data = dataDir(),
  timeoutMs = 15 * 60 * 1000,
} = {}) {
  mkdirSync(data, { recursive: true });
  const lockDir = join(data, ".lock");
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const status = runtimeStatus(root, data);
    if (status.ready) return status;
    if (tryLock(lockDir)) {
      try {
        const current = stamps(root, data);
        if (runtimeStatus(root, data).ready) return runtimeStatus(root, data);
        log(data, `bootstrap start (root ${root}, build ${current.build})`);
        install(root, data, current);
        compile(root, data);
        writeFileSync(join(data, ".build-stamp"), `${current.build}\n`);
        log(data, "bootstrap done");
        return runtimeStatus(root, data);
      } catch (err) {
        log(data, `bootstrap failed: ${err?.message ?? err}`);
        throw err;
      } finally {
        rmSync(lockDir, { recursive: true, force: true });
      }
    }
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for the llm-wiki runtime install");
    await sleep(POLL_MS);
  }
}

/**
 * Start the installer as a detached process so it survives its caller: Claude
 * Code kills an MCP server that misses the 30-second connect timeout, and an
 * install running inside it would die half-way.
 */
export function startBackgroundInstall(root = pluginRoot(), data = dataDir()) {
  if (runtimeStatus(root, data).ready) return;
  mkdirSync(data, { recursive: true });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data },
  });
  child.unref();
}

/**
 * Wait for a background install to make the runtime current. Throws when the
 * installer is gone without producing it (see bootstrap.log) or on timeout.
 */
export async function waitForRuntime({
  root = pluginRoot(),
  data = dataDir(),
  timeoutMs = 15 * 60 * 1000,
  startGraceMs = 10_000,
} = {}) {
  const started = Date.now();
  while (true) {
    const status = runtimeStatus(root, data);
    if (status.ready) return status;
    const elapsed = Date.now() - started;
    const installing = existsSync(join(data, ".lock"));
    if (!installing && elapsed > startGraceMs) {
      throw new Error(`the runtime install did not finish; see ${join(data, "bootstrap.log")}`);
    }
    if (elapsed > timeoutMs) throw new Error("Timed out waiting for the llm-wiki runtime install");
    await sleep(POLL_MS);
  }
}

async function main() {
  const root = pluginRoot();
  const data = dataDir();
  if (process.argv.includes("--background")) {
    // Drain stdin so Claude Code's hook input pipe closes cleanly.
    process.stdin.resume();
    process.stdin.on("error", () => {});
    startBackgroundInstall(root, data);
    process.exit(0);
  }
  try {
    await ensureRuntime({ root, data });
  } catch (err) {
    process.stderr.write(`[llm-wiki] runtime bootstrap failed: ${err?.message ?? err}\n`);
    process.exit(1);
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) await main();
