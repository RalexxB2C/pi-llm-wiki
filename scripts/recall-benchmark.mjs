#!/usr/bin/env node

/**
 * Real-vault recall benchmark (issue #5).
 *
 * Runs the shipped recall against a developer's own vaults — both surfaces:
 * MCP `wiki_recall` (top 5, no score floor, personal vault included) and
 * auto-recall (top 3, minScore 5, primary vault only) — and prints hits/slots
 * and MRR per language and mode.
 *
 * The query file lives OUTSIDE the repo because it lists private page IDs:
 *   { "version": 1, "queries": [{ "id", "lang": "ru"|"en", "query", "expected": [pageIds] }] }
 *
 * Usage:
 *   node scripts/recall-benchmark.mjs --project <dir> --queries <file>
 *     [--personal <root>]   personal vault root (defaults to $WIKI_HOME or ~)
 *     [--out <file>]        write stats and per-query rankings as JSON
 */

import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const options = {};
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith("--")) continue;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error(`Missing value for ${arg}`);
    process.exit(2);
  }
  options[arg.slice(2)] = value;
  i++;
}

if (!options.project || !options.queries) {
  console.error(
    "Usage: node scripts/recall-benchmark.mjs --project <dir> --queries <file> [--personal <root>] [--out <file>]",
  );
  process.exit(2);
}

const root = resolve(import.meta.dirname, "..");
const vitest = join(root, "node_modules", "vitest", "vitest.mjs");
// test/setup-env.ts points PI_CODING_AGENT_DIR at a temp dir to keep unit tests
// hermetic; the benchmark needs the REAL agent settings to find the embedder.
const agentDir = process.env.PI_CODING_AGENT_DIR;

const env = {
  ...process.env,
  WIKI_BENCH_PROJECT: resolve(options.project),
  WIKI_BENCH_QUERIES: resolve(options.queries),
  ...(options.out ? { WIKI_BENCH_OUT: resolve(options.out) } : {}),
  ...(options.personal ? { WIKI_HOME: resolve(options.personal) } : {}),
  ...(agentDir ? { WIKI_BENCH_AGENT_DIR: agentDir } : {}),
};

const result = spawnSync(
  process.execPath,
  [vitest, "run", "test/recall-benchmark.test.ts", "--reporter=verbose"],
  { cwd: root, env, stdio: "inherit" },
);

process.exit(result.status ?? 1);
